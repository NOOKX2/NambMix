// nambmix-tap (Windows): captures all system audio via WASAPI Process Loopback
// excluding NambMix's own process tree, and streams interleaved stereo Float32 PCM to stdout.
//
// Usage: nambmix-tap.exe --exclude-pid <pid>
// stderr carries JSON status lines: {"event":"ready","sampleRate":48000} / {"event":"error","message":"..."}

use std::io::{self, Read, Write};
use std::mem::size_of;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;

use windows::core::{implement, IUnknown, Interface, HRESULT, PCWSTR, PROPVARIANT};
use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
use windows::Win32::Media::Audio::{
    ActivateAudioInterfaceAsync, IActivateAudioInterfaceAsyncOperation,
    IActivateAudioInterfaceCompletionHandler, IActivateAudioInterfaceCompletionHandler_Impl,
    IAudioCaptureClient, IAudioClient, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED,
    AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
    AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
    AUDIOCLIENT_ACTIVATION_PARAMS, AUDIOCLIENT_ACTIVATION_PARAMS_0,
    AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK, AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS,
    PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE, VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
    WAVEFORMATEX,
};
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
use windows::Win32::System::Threading::{CreateEventW, SetEvent, WaitForSingleObject};

const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;
const VT_BLOB: u16 = 65;

#[repr(C)]
struct RawPropVariantBlob {
    vt: u16,
    reserved1: u16,
    reserved2: u16,
    reserved3: u16,
    cb_size: u32,
    _pad: u32,
    p_blob_data: *mut u8,
}

const SAMPLE_RATE: u32 = 48_000;
const CHANNELS: u16 = 2;
const BITS_PER_SAMPLE: u16 = 32;

fn emit_json(json: &str) {
    let mut err = io::stderr().lock();
    let _ = writeln!(err, "{json}");
    let _ = err.flush();
}

fn emit_error(msg: &str) {
    let escaped = msg.replace('\\', "\\\\").replace('"', "\\\"");
    emit_json(&format!(r#"{{"event":"error","message":"{escaped}"}}"#));
}

fn fail(msg: &str) -> ! {
    emit_error(msg);
    std::process::exit(1);
}

fn parse_exclude_pid() -> u32 {
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        if arg == "--exclude-pid" {
            if let Some(val) = args.next() {
                if let Ok(pid) = val.parse::<u32>() {
                    return pid;
                }
            }
        }
    }
    std::process::id()
}

#[implement(IActivateAudioInterfaceCompletionHandler)]
struct ActivationHandler {
    event: HANDLE,
}

impl IActivateAudioInterfaceCompletionHandler_Impl for ActivationHandler_Impl {
    fn ActivateCompleted(
        &self,
        _activateoperation: Option<&IActivateAudioInterfaceAsyncOperation>,
    ) -> windows::core::Result<()> {
        unsafe {
            let _ = SetEvent(self.event);
        }
        Ok(())
    }
}

unsafe fn activate_process_loopback(exclude_pid: u32) -> Result<IAudioClient, String> {
    let event = CreateEventW(None, false, false, PCWSTR::null())
        .map_err(|e| format!("CreateEventW failed: {e}"))?;

    let mut params = AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                TargetProcessId: exclude_pid,
                ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
            },
        },
    };

    let raw_prop = RawPropVariantBlob {
        vt: VT_BLOB,
        reserved1: 0,
        reserved2: 0,
        reserved3: 0,
        cb_size: size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
        _pad: 0,
        p_blob_data: (&mut params as *mut AUDIOCLIENT_ACTIVATION_PARAMS).cast(),
    };
    let prop_ptr = (&raw_prop as *const RawPropVariantBlob).cast::<PROPVARIANT>();

    let handler: IActivateAudioInterfaceCompletionHandler = ActivationHandler { event }.into();
    let op = ActivateAudioInterfaceAsync(
        VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
        &IAudioClient::IID,
        Some(prop_ptr),
        &handler,
    )
    .map_err(|e| format!("ActivateAudioInterfaceAsync failed: {e}"))?;

    let wait_res = WaitForSingleObject(event, 5_000);
    let _ = CloseHandle(event);
    if wait_res != WAIT_OBJECT_0 {
        return Err("WASAPI process loopback activation timed out".into());
    }

    let mut hr = HRESULT(0);
    let mut unk: Option<IUnknown> = None;
    op.GetActivateResult(&mut hr, &mut unk)
        .map_err(|e| format!("GetActivateResult failed: {e}"))?;
    if hr.is_err() {
        return Err(format!(
            "WASAPI process loopback not supported (HRESULT 0x{:08X}) — ต้องใช้ Windows 10 21H2+ หรือ Windows 11",
            hr.0 as u32
        ));
    }

    let client: IAudioClient = unk
        .ok_or_else(|| "ActivateAudioInterfaceAsync returned null interface".to_string())?
        .cast()
        .map_err(|e| format!("Cast to IAudioClient failed: {e}"))?;

    Ok(client)
}

fn main() {
    let exclude_pid = parse_exclude_pid();

    let stop = Arc::new(AtomicBool::new(false));
    let stop_stdin = Arc::clone(&stop);
    thread::spawn(move || {
        let mut buf = [0u8; 64];
        let mut stdin = io::stdin();
        loop {
            match stdin.read(&mut buf) {
                Ok(0) | Err(_) => {
                    stop_stdin.store(true, Ordering::Relaxed);
                    break;
                }
                Ok(_) => {}
            }
        }
    });

    unsafe {
        if let Err(e) = CoInitializeEx(None, COINIT_MULTITHREADED).ok() {
            fail(&format!("CoInitializeEx failed: {e}"));
        }

        let client = match activate_process_loopback(exclude_pid) {
            Ok(c) => c,
            Err(msg) => {
                CoUninitialize();
                fail(&msg);
            }
        };

        let block_align = CHANNELS * (BITS_PER_SAMPLE / 8);
        let format = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_IEEE_FLOAT as u16,
            nChannels: CHANNELS,
            nSamplesPerSec: SAMPLE_RATE,
            nAvgBytesPerSec: SAMPLE_RATE * block_align as u32,
            nBlockAlign: block_align,
            wBitsPerSample: BITS_PER_SAMPLE,
            cbSize: 0,
        };

        let flags = AUDCLNT_STREAMFLAGS_LOOPBACK
            | AUDCLNT_STREAMFLAGS_EVENTCALLBACK
            | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
            | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;

        // 20ms buffer (200_000 in 100ns units)
        if let Err(e) = client.Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            flags,
            200_000,
            0,
            &format,
            None,
        ) {
            CoUninitialize();
            fail(&format!("IAudioClient::Initialize failed: {e}"));
        }

        let ready_event = match CreateEventW(None, false, false, PCWSTR::null()) {
            Ok(h) => h,
            Err(e) => {
                CoUninitialize();
                fail(&format!("CreateEventW failed: {e}"));
            }
        };

        if let Err(e) = client.SetEventHandle(ready_event) {
            let _ = CloseHandle(ready_event);
            CoUninitialize();
            fail(&format!("SetEventHandle failed: {e}"));
        }

        let capture: IAudioCaptureClient = match client.GetService() {
            Ok(c) => c,
            Err(e) => {
                let _ = CloseHandle(ready_event);
                CoUninitialize();
                fail(&format!("GetService(IAudioCaptureClient) failed: {e}"));
            }
        };

        if let Err(e) = client.Start() {
            let _ = CloseHandle(ready_event);
            CoUninitialize();
            fail(&format!("IAudioClient::Start failed: {e}"));
        }

        emit_json(&format!(r#"{{"event":"ready","sampleRate":{SAMPLE_RATE}}}"#));

        let mut stdout = io::stdout().lock();
        let mut silence = Vec::<u8>::new();

        while !stop.load(Ordering::Relaxed) {
            let _ = WaitForSingleObject(ready_event, 100);
            if stop.load(Ordering::Relaxed) {
                break;
            }

            loop {
                let packet_len = match capture.GetNextPacketSize() {
                    Ok(n) => n,
                    Err(_) => break,
                };
                if packet_len == 0 {
                    break;
                }

                let mut data_ptr: *mut u8 = std::ptr::null_mut();
                let mut num_frames: u32 = 0;
                let mut buf_flags: u32 = 0;

                if capture
                    .GetBuffer(&mut data_ptr, &mut num_frames, &mut buf_flags, None, None)
                    .is_err()
                {
                    break;
                }

                let byte_len = (num_frames as usize) * (block_align as usize);
                let write_res = if (buf_flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0
                    || data_ptr.is_null()
                {
                    if silence.len() < byte_len {
                        silence.resize(byte_len, 0);
                    }
                    stdout.write_all(&silence[..byte_len])
                } else {
                    let slice = std::slice::from_raw_parts(data_ptr, byte_len);
                    stdout.write_all(slice)
                };

                let _ = capture.ReleaseBuffer(num_frames);

                if write_res.is_err() {
                    stop.store(true, Ordering::Relaxed);
                    break;
                }
            }
            let _ = stdout.flush();
        }

        let _ = client.Stop();
        let _ = CloseHandle(ready_event);
        CoUninitialize();
    }
}
