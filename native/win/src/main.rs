// nambmix-tap (Windows): captures all system audio via WASAPI Process Loopback
// excluding NambMix's own process tree, and streams interleaved stereo Float32 PCM to stdout.
//
// Usage: nambmix-tap.exe --exclude-pid <pid>
// stderr carries JSON status lines: {"event":"ready","sampleRate":48000} / {"event":"error","message":"..."}

use std::ffi::c_void;
use std::io::{self, Read, Write};
use std::mem::size_of;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;

use windows::core::{implement, IUnknown, Interface, HRESULT, PCWSTR, PROPVARIANT, GUID, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
use windows::Win32::Media::Audio::{
    eConsole, eRender, IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
};
use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_ALL, STGM_READ};
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;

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

// ---------------- Utility modes: list / set default output device ----------------
//
//   nambmix-tap.exe --list-render            -> stdout JSON: [{"id","name","default"}, ...]
//   nambmix-tap.exe --set-default <deviceId> -> sets console/multimedia/communications default
//
// Used by NambMix to route all system audio into VB-CABLE while the app is running.

const CLSID_POLICY_CONFIG: GUID = GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);
const IID_POLICY_CONFIG: GUID = GUID::from_u128(0xf8679f50_850a_41cf_9c72_430f290290c8);
const VT_LPWSTR: u16 = 31;

/// Undocumented but long-standing IPolicyConfig (Windows 10/11) vtable. Only the slots we
/// call are typed; the others are placeholders so SetDefaultEndpoint lands at the right index.
#[repr(C)]
struct PolicyConfigVtbl {
    query_interface: usize,
    add_ref: usize,
    release: usize,
    get_mix_format: usize,
    get_device_format: usize,
    reset_device_format: usize,
    set_device_format: usize,
    get_processing_period: usize,
    set_processing_period: usize,
    get_share_mode: usize,
    set_share_mode: usize,
    get_property_value: usize,
    set_property_value: usize,
    set_default_endpoint: unsafe extern "system" fn(*mut c_void, PCWSTR, u32) -> HRESULT,
    set_endpoint_visibility: usize,
}

unsafe fn take_pwstr(p: PWSTR) -> String {
    let s = p.to_string().unwrap_or_default();
    CoTaskMemFree(Some(p.0 as *const c_void));
    s
}

unsafe fn friendly_name(dev: &IMMDevice) -> String {
    let Ok(store): Result<IPropertyStore, _> = dev.OpenPropertyStore(STGM_READ) else { return String::new() };
    let Ok(pv) = store.GetValue(&PKEY_Device_FriendlyName) else { return String::new() };
    // PROPVARIANT layout (x86/x64): vt at offset 0, pointer payload at offset 8.
    let base = &pv as *const PROPVARIANT as *const u8;
    if *(base as *const u16) != VT_LPWSTR {
        return String::new();
    }
    let p = *(base.add(8) as *const *const u16);
    if p.is_null() {
        return String::new();
    }
    let mut len = 0;
    while *p.add(len) != 0 {
        len += 1;
    }
    String::from_utf16_lossy(std::slice::from_raw_parts(p, len))
}

unsafe fn current_default_id() -> Result<String, String> {
    let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
        .map_err(|e| format!("CoCreateInstance(MMDeviceEnumerator) failed: {e}"))?;
    let dev = en
        .GetDefaultAudioEndpoint(eRender, eConsole)
        .map_err(|e| format!("GetDefaultAudioEndpoint failed: {e}"))?;
    let id = dev.GetId().map_err(|e| format!("GetId failed: {e}"))?;
    Ok(take_pwstr(id))
}

fn json_str(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

unsafe fn list_render() -> Result<String, String> {
    let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
        .map_err(|e| format!("CoCreateInstance(MMDeviceEnumerator) failed: {e}"))?;
    let default_id = current_default_id()?;
    let coll = en
        .EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)
        .map_err(|e| format!("EnumAudioEndpoints failed: {e}"))?;
    let count = coll.GetCount().map_err(|e| format!("GetCount failed: {e}"))?;
    let mut parts = Vec::new();
    for i in 0..count {
        let dev = coll.Item(i).map_err(|e| format!("Item failed: {e}"))?;
        let id = take_pwstr(dev.GetId().map_err(|e| format!("GetId failed: {e}"))?);
        let name = friendly_name(&dev);
        let is_default = id == default_id;
        parts.push(format!(
            "{{\"id\":{},\"name\":{},\"default\":{}}}",
            json_str(&id),
            json_str(&name),
            is_default
        ));
    }
    Ok(format!("[{}]", parts.join(",")))
}

unsafe fn set_default(device_id: &str) -> Result<(), String> {
    let unk: IUnknown = CoCreateInstance(&CLSID_POLICY_CONFIG, None, CLSCTX_ALL)
        .map_err(|e| format!("CoCreateInstance(PolicyConfig) failed: {e}"))?;
    let mut raw: *mut c_void = std::ptr::null_mut();
    unk.query(&IID_POLICY_CONFIG, &mut raw)
        .ok()
        .map_err(|e| format!("QueryInterface(IPolicyConfig) failed: {e}"))?;
    let policy = IUnknown::from_raw(raw);

    let wide: Vec<u16> = device_id.encode_utf16().chain(std::iter::once(0)).collect();
    let vtbl = *(policy.as_raw() as *const *const PolicyConfigVtbl);
    // eConsole = 0, eMultimedia = 1, eCommunications = 2
    for role in [0u32, 1, 2] {
        let hr = ((*vtbl).set_default_endpoint)(policy.as_raw(), PCWSTR(wide.as_ptr()), role);
        if hr.is_err() {
            return Err(format!("SetDefaultEndpoint(role {role}) failed: 0x{:08X}", hr.0 as u32));
        }
    }
    drop(policy);

    let now = current_default_id()?;
    if now != device_id {
        return Err("ตั้งค่าอุปกรณ์เริ่มต้นไม่สำเร็จ (ค่าที่อ่านกลับไม่ตรง)".into());
    }
    Ok(())
}

/// Returns Some(exit_code) when a utility mode was requested, None for normal tap mode.
fn run_utility(argv: &[String]) -> Option<i32> {
    let pos = argv.iter().position(|a| a == "--list-render" || a == "--set-default")?;
    let list_mode = argv[pos] == "--list-render";
    unsafe {
        if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
            emit_error("CoInitializeEx failed");
            return Some(1);
        }
        let result: Result<(), String> = if list_mode {
            list_render().map(|json| println!("{json}"))
        } else {
            match argv.get(pos + 1) {
                Some(id) => set_default(id).map(|_| println!("{{\"ok\":true}}")),
                None => Err("missing device id for --set-default".into()),
            }
        };
        CoUninitialize();
        match result {
            Ok(()) => Some(0),
            Err(msg) => {
                emit_error(&msg);
                Some(1)
            }
        }
    }
}

fn main() {
    let argv: Vec<String> = std::env::args().collect();
    if let Some(code) = run_utility(&argv) {
        std::process::exit(code);
    }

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
