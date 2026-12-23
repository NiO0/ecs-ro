//! Talking to a DualSense over HID on Windows: finding it, and sending it output reports (the
//! lightbar, the player LEDs and, over Bluetooth, the rumble that stands in for the HD haptics).
//! Plain Win32 calls (SetupAPI, HID, kernel32), so no extra crate is needed.
//!
//! The report layout follows the Linux `hid-playstation` driver: a 47-byte common block, sent as
//! report 0x02 over USB, or as report 0x31 with a sequence tag and a CRC32 over Bluetooth.

/// Sony's USB vendor id, and the DualSense and DualSense Edge product ids.
pub const SONY: u16 = 0x054C;
pub const DUALSENSE: u16 = 0x0CE6;
pub const DUALSENSE_EDGE: u16 = 0x0DF2;

/// How the controller is connected. Over USB its audio device carries the HD haptics and the
/// speaker; over Bluetooth only the rumble in the output report is available.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Transport {
    Usb,
    Bluetooth,
}

/// What the game wants the controller's own outputs to show.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Outputs {
    pub lightbar: [u8; 3],
    /// The five player LEDs under the touchpad, one bit each (bit 2 is the middle one).
    pub player_leds: u8,
    /// Rumble emulation (Bluetooth only): the right (light, fast) and left (heavy) motors.
    pub rumble: [u8; 2],
}

/// `valid_flag0`: rumble emulation, using it instead of the audio-driven haptics.
const FLAG0_COMPATIBLE_VIBRATION: u8 = 1 << 0;
const FLAG0_HAPTICS_SELECT: u8 = 1 << 1;
/// `valid_flag1`: the lightbar colour and the player LEDs.
const FLAG1_LIGHTBAR: u8 = 1 << 2;
const FLAG1_PLAYER_LEDS: u8 = 1 << 4;
/// `valid_flag2`: take over the lightbar from the start-up animation; newer firmware's rumble.
const FLAG2_LIGHTBAR_SETUP: u8 = 1 << 1;
const FLAG2_COMPATIBLE_VIBRATION2: u8 = 1 << 2;
/// `lightbar_setup`: fade the start-up light out, handing the lightbar to us.
const LIGHTBAR_SETUP_LIGHT_OUT: u8 = 1 << 1;

const COMMON_LEN: usize = 47;
pub const USB_REPORT_ID: u8 = 0x02;
pub const BT_REPORT_ID: u8 = 0x31;
pub const BT_REPORT_LEN: usize = 78;

/// The 47-byte block both transports share.
fn common_block(outputs: &Outputs, transport: Transport, first: bool) -> [u8; COMMON_LEN] {
    let mut c = [0u8; COMMON_LEN];
    c[1] = FLAG1_LIGHTBAR | FLAG1_PLAYER_LEDS;
    if transport == Transport::Bluetooth {
        // Over USB the actuators play the audio device's haptic channels; selecting rumble here
        // would silence them.
        c[0] |= FLAG0_COMPATIBLE_VIBRATION | FLAG0_HAPTICS_SELECT;
        c[38] |= FLAG2_COMPATIBLE_VIBRATION2;
        c[2] = outputs.rumble[0];
        c[3] = outputs.rumble[1];
    }
    if first {
        c[38] |= FLAG2_LIGHTBAR_SETUP;
        c[41] = LIGHTBAR_SETUP_LIGHT_OUT;
    }
    c[43] = outputs.player_leds & 0x1F;
    c[44..47].copy_from_slice(&outputs.lightbar);
    c
}

/// The output report to write, `len` bytes long (the device's output report length).
/// `seq` counts Bluetooth reports (the controller ignores repeats of a tag).
pub fn output_report(outputs: &Outputs, transport: Transport, seq: u8, first: bool, len: usize) -> Vec<u8> {
    let common = common_block(outputs, transport, first);
    match transport {
        Transport::Usb => {
            let mut report = vec![0u8; len.max(1 + COMMON_LEN)];
            report[0] = USB_REPORT_ID;
            report[1..1 + COMMON_LEN].copy_from_slice(&common);
            report
        }
        Transport::Bluetooth => {
            let mut report = vec![0u8; BT_REPORT_LEN.max(len)];
            report[0] = BT_REPORT_ID;
            report[1] = (seq & 0x0F) << 4;
            report[2] = 0x10;
            report[3..3 + COMMON_LEN].copy_from_slice(&common);
            // The CRC covers a 0xA2 "output" header byte, then the report up to the CRC.
            let crc = crc32(&[&[0xA2], &report[..BT_REPORT_LEN - 4]]);
            report[BT_REPORT_LEN - 4..BT_REPORT_LEN].copy_from_slice(&crc.to_le_bytes());
            report
        }
    }
}

/// CRC-32 (IEEE, reflected), as Bluetooth DualSense reports use.
pub fn crc32(parts: &[&[u8]]) -> u32 {
    let mut crc = !0u32;
    for byte in parts.iter().flat_map(|p| p.iter()) {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = if crc & 1 != 0 {
                (crc >> 1) ^ 0xEDB8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

#[cfg(windows)]
pub use windows::{Controller, find};

#[cfg(not(windows))]
pub use elsewhere::{Controller, find};

#[cfg(windows)]
mod windows {
    use std::{ffi::c_void, io};

    use super::{DUALSENSE, DUALSENSE_EDGE, Outputs, SONY, Transport, output_report};

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    #[repr(C)]
    struct InterfaceData {
        size: u32,
        class: Guid,
        flags: u32,
        reserved: usize,
    }

    #[repr(C)]
    struct Attributes {
        size: u32,
        vendor_id: u16,
        product_id: u16,
        version: u16,
    }

    /// `HIDP_CAPS`: the report lengths, then fields this code doesn't read.
    #[repr(C)]
    struct Caps {
        usage: u16,
        usage_page: u16,
        input_report_length: u16,
        output_report_length: u16,
        feature_report_length: u16,
        rest: [u16; 27],
    }

    const DIGCF_PRESENT: u32 = 0x02;
    const DIGCF_DEVICEINTERFACE: u32 = 0x10;
    const GENERIC_READ: u32 = 0x8000_0000;
    const GENERIC_WRITE: u32 = 0x4000_0000;
    const FILE_SHARE_READ_WRITE: u32 = 0x1 | 0x2;
    const OPEN_EXISTING: u32 = 3;
    const INVALID: *mut c_void = -1isize as *mut c_void;
    const HIDP_STATUS_SUCCESS: i32 = 0x0011_0000;

    #[link(name = "setupapi", kind = "raw-dylib")]
    unsafe extern "system" {
        fn SetupDiGetClassDevsW(
            class: *const Guid,
            enumerator: *const u16,
            parent: *mut c_void,
            flags: u32,
        ) -> *mut c_void;
        fn SetupDiEnumDeviceInterfaces(
            set: *mut c_void,
            device: *const c_void,
            class: *const Guid,
            index: u32,
            data: *mut InterfaceData,
        ) -> i32;
        fn SetupDiGetDeviceInterfaceDetailW(
            set: *mut c_void,
            data: *const InterfaceData,
            detail: *mut c_void,
            size: u32,
            required: *mut u32,
            device: *mut c_void,
        ) -> i32;
        fn SetupDiDestroyDeviceInfoList(set: *mut c_void) -> i32;
    }

    #[link(name = "hid", kind = "raw-dylib")]
    unsafe extern "system" {
        fn HidD_GetHidGuid(guid: *mut Guid);
        fn HidD_GetAttributes(device: *mut c_void, attributes: *mut Attributes) -> u8;
        fn HidD_GetPreparsedData(device: *mut c_void, data: *mut isize) -> u8;
        fn HidD_FreePreparsedData(data: isize) -> u8;
        fn HidP_GetCaps(data: isize, caps: *mut Caps) -> i32;
    }

    #[link(name = "kernel32", kind = "raw-dylib")]
    unsafe extern "system" {
        fn CreateFileW(
            name: *const u16,
            access: u32,
            share: u32,
            security: *const c_void,
            disposition: u32,
            flags: u32,
            template: *mut c_void,
        ) -> *mut c_void;
        fn WriteFile(file: *mut c_void, buffer: *const u8, len: u32, written: *mut u32, overlapped: *mut c_void)
        -> i32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }

    /// An open DualSense HID device.
    pub struct Controller {
        handle: *mut c_void,
        pub transport: Transport,
        pub product_id: u16,
        output_len: usize,
        seq: u8,
        sent_first: bool,
    }

    // SAFETY: the handle is a plain kernel file handle, usable from any thread; it is only used
    // through `&mut self` and closed once, on drop.
    unsafe impl Send for Controller {}

    impl Drop for Controller {
        fn drop(&mut self) {
            // SAFETY: the handle came from CreateFileW and is closed only here.
            unsafe { CloseHandle(self.handle) };
        }
    }

    impl Controller {
        /// Sends the outputs (the first report also takes the lightbar over).
        pub fn write(&mut self, outputs: &Outputs) -> io::Result<()> {
            let report = output_report(outputs, self.transport, self.seq, !self.sent_first, self.output_len);
            self.seq = self.seq.wrapping_add(1) & 0x0F;
            let mut written = 0u32;
            // SAFETY: the buffer outlives the call and its length is passed with it; the handle
            // is open (it is closed only on drop).
            let ok = unsafe {
                WriteFile(
                    self.handle,
                    report.as_ptr(),
                    report.len() as u32,
                    &mut written,
                    std::ptr::null_mut(),
                )
            };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            self.sent_first = true;
            Ok(())
        }
    }

    fn wide(path: &[u16]) -> Vec<u16> {
        path.iter()
            .copied()
            .take_while(|&c| c != 0)
            .chain(std::iter::once(0))
            .collect()
    }

    /// Opens the first DualSense (or Edge) that accepts output reports.
    pub fn find() -> Option<Controller> {
        let mut guid = Guid::default();
        // SAFETY: every call below gets pointers to locals or to buffers sized as the API asks;
        // the device set is destroyed before returning and handles we don't keep are closed.
        unsafe {
            HidD_GetHidGuid(&mut guid);
            let set = SetupDiGetClassDevsW(
                &guid,
                std::ptr::null(),
                std::ptr::null_mut(),
                DIGCF_PRESENT | DIGCF_DEVICEINTERFACE,
            );
            if set == INVALID {
                return None;
            }
            let mut found = None;
            for index in 0.. {
                let mut data = InterfaceData {
                    size: size_of::<InterfaceData>() as u32,
                    class: Guid::default(),
                    flags: 0,
                    reserved: 0,
                };
                if SetupDiEnumDeviceInterfaces(set, std::ptr::null(), &guid, index, &mut data) == 0 {
                    break;
                }
                let mut required = 0u32;
                SetupDiGetDeviceInterfaceDetailW(
                    set,
                    &data,
                    std::ptr::null_mut(),
                    0,
                    &mut required,
                    std::ptr::null_mut(),
                );
                if required < 8 {
                    continue;
                }
                // SP_DEVICE_INTERFACE_DETAIL_DATA_W: a u32 size, then the path. Its declared
                // size is 8 on 64-bit Windows (6 on 32-bit).
                let mut buffer = vec![0u16; required as usize / 2 + 1];
                let header = buffer.as_mut_ptr() as *mut u32;
                *header = if cfg!(target_pointer_width = "64") { 8 } else { 6 };
                if SetupDiGetDeviceInterfaceDetailW(
                    set,
                    &data,
                    buffer.as_mut_ptr() as *mut c_void,
                    required,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                ) == 0
                {
                    continue;
                }
                let path = wide(&buffer[2..]);
                let lower = String::from_utf16_lossy(&path).to_lowercase();
                if !lower.contains("vid_054c") {
                    continue;
                }
                let handle = CreateFileW(
                    path.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE,
                    FILE_SHARE_READ_WRITE,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    0,
                    std::ptr::null_mut(),
                );
                if handle == INVALID {
                    continue;
                }
                let mut attributes = Attributes {
                    size: size_of::<Attributes>() as u32,
                    vendor_id: 0,
                    product_id: 0,
                    version: 0,
                };
                let mut preparsed = 0isize;
                let mut caps: Caps = std::mem::zeroed();
                let usable = HidD_GetAttributes(handle, &mut attributes) != 0
                    && attributes.vendor_id == SONY
                    && matches!(attributes.product_id, DUALSENSE | DUALSENSE_EDGE)
                    && HidD_GetPreparsedData(handle, &mut preparsed) != 0
                    && {
                        let ok = HidP_GetCaps(preparsed, &mut caps) == HIDP_STATUS_SUCCESS;
                        HidD_FreePreparsedData(preparsed);
                        ok
                    }
                    && caps.output_report_length > 0;
                if !usable {
                    CloseHandle(handle);
                    continue;
                }
                // Bluetooth reports are 78 bytes; USB ones are shorter.
                let transport = if caps.output_report_length as usize >= super::BT_REPORT_LEN {
                    Transport::Bluetooth
                } else {
                    Transport::Usb
                };
                found = Some(Controller {
                    handle,
                    transport,
                    product_id: attributes.product_id,
                    output_len: caps.output_report_length as usize,
                    seq: 0,
                    sent_first: false,
                });
                break;
            }
            SetupDiDestroyDeviceInfoList(set);
            found
        }
    }
}

#[cfg(not(windows))]
mod elsewhere {
    use std::io;

    use super::{Outputs, Transport};

    /// Only Windows talks to the controller directly for now.
    pub struct Controller {
        pub transport: Transport,
        pub product_id: u16,
    }

    impl Controller {
        pub fn write(&mut self, _outputs: &Outputs) -> io::Result<()> {
            Ok(())
        }
    }

    pub fn find() -> Option<Controller> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc32_matches_the_standard_check_value() {
        assert_eq!(crc32(&[b"123456789"]), 0xCBF4_3926);
        assert_eq!(crc32(&[b"1234", b"56789"]), 0xCBF4_3926);
    }

    #[test]
    fn reports_carry_the_lightbar_and_leds_where_the_controller_reads_them() {
        let outputs = Outputs {
            lightbar: [10, 20, 30],
            player_leds: 0b00100,
            rumble: [5, 6],
        };
        let usb = output_report(&outputs, Transport::Usb, 0, true, 48);
        assert_eq!(usb.len(), 48);
        assert_eq!(
            (usb[0], usb[2], usb[44], &usb[45..48]),
            (0x02, FLAG1_LIGHTBAR | FLAG1_PLAYER_LEDS, 0b00100, &[10u8, 20, 30][..])
        );
        assert_eq!(usb[1], 0, "USB keeps the audio haptics: no rumble emulation");
        assert_eq!(usb[42], LIGHTBAR_SETUP_LIGHT_OUT);

        let bt = output_report(&outputs, Transport::Bluetooth, 3, false, 78);
        assert_eq!((bt.len(), bt[0], bt[1], bt[2]), (78, 0x31, 0x30, 0x10));
        assert_eq!((bt[3] & 0x03, bt[5], bt[6]), (0x03, 5, 6));
        let crc = u32::from_le_bytes(bt[74..78].try_into().unwrap());
        assert_eq!(crc, crc32(&[&[0xA2], &bt[..74]]));
    }
}
