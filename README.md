# NambMix Audio Enhancer

โปรแกรมปรับเสียง desktop (Electron) หน้าตาแนว DFX Audio Enhancer + Voicemeeter
ใช้ได้ทั้ง macOS และ Windows

## Build

```bash
bun install
bun start            # รันทดสอบ
bun run dist:mac     # -> dist/NambMix-1.0.0-mac-arm64.dmg, dist/NambMix-1.0.0-mac-x64.dmg
bun run dist:win     # -> dist/NambMix-1.0.0-win-x64.exe (build บน Mac ได้เลย)
bun run dist         # ทั้งสองแบบ
```

## ติดตั้ง

- **macOS**: เปิดไฟล์ `.dmg` แล้วลากไอคอนแอปไปไว้ใน Applications
  แอปนี้ไม่ได้ sign ด้วย Apple Developer ID ครั้งแรกให้คลิกขวาที่แอป แล้วเลือก Open
  ถ้ายังเปิดไม่ได้ ให้รัน `xattr -dr com.apple.quarantine "/Applications/NambMix Audio Enhancer.app"`
- **Windows**: รันไฟล์ `.exe` ถ้า SmartScreen เตือน ให้กด More info แล้วเลือก Run anyway

## ปรับเสียงทั้งเครื่อง

แอปทำงานแบบเดียวกับ Voicemeeter คือรับเสียงจาก virtual cable แล้วส่งออกลำโพงจริง

| | macOS | Windows |
|---|---|---|
| ติดตั้ง | [BlackHole 2ch](https://existential.audio/blackhole/) | [VB-CABLE](https://vb-audio.com/Cable/) |
| Output ของเครื่อง | BlackHole 2ch | CABLE Input |
| ปุ่ม INPUT ในแอป | BlackHole 2ch | CABLE Output |
| ปุ่ม A1 ในแอป | ลำโพงหรือหูฟังจริง | ลำโพงหรือหูฟังจริง |

ถ้ายังไม่ได้ติดตั้ง virtual cable ให้เลือก **INPUT → เปิดไฟล์เพลงเพื่อทดสอบ** เพื่อลองฟังเอฟเฟกต์ก่อนได้
# NambMix
