// Cash Drawer & Scanner Sound Hardware Helpers (100% client-side, offline-safe)

interface WebSerialPortLike {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  getInfo?(): { usbVendorId?: number; usbProductId?: number };
}

interface NavigatorWithSerial {
  serial?: {
    requestPort(): Promise<WebSerialPortLike>;
    getPorts(): Promise<WebSerialPortLike[]>;
  };
}

let activeSerialPort: WebSerialPortLike | null = null;
let openBaudRate: number | null = null;

export function isWebSerialSupported(): boolean {
  if (typeof navigator === 'undefined') return false;
  return Boolean((navigator as unknown as NavigatorWithSerial).serial);
}

export function isCashDrawerSerialConnected(): boolean {
  return Boolean(activeSerialPort);
}

export async function getPreviouslyAuthorizedSerialCount(): Promise<number> {
  if (!isWebSerialSupported()) return 0;
  try {
    const ports = await (navigator as unknown as NavigatorWithSerial).serial!.getPorts();
    return Array.isArray(ports) ? ports.length : 0;
  } catch {
    return 0;
  }
}

export async function connectCashDrawerSerial(baudRate = 9600): Promise<{ connected: boolean; label: string }> {
  if (!isWebSerialSupported()) {
    throw new Error(
      'Direct USB Serial is only supported in Google Chrome or Microsoft Edge on desktop. You can still pop your cash drawer automatically via Thermal Printer print-to-kick.',
    );
  }

  const serial = (navigator as unknown as NavigatorWithSerial).serial!;
  const port = await serial.requestPort();

  if (activeSerialPort && activeSerialPort !== port) {
    try {
      await activeSerialPort.close();
    } catch {
      // ignore close errors on previous port
    }
  }

  if (!port.writable) {
    await port.open({ baudRate });
  }
  activeSerialPort = port;
  openBaudRate = baudRate;

  const info = port.getInfo?.();
  const label = info?.usbVendorId
    ? `USB Serial (VID ${info.usbVendorId.toString(16).toUpperCase()})`
    : 'USB Cash Drawer / Serial Printer';
  return { connected: true, label };
}

export async function disconnectCashDrawerSerial(): Promise<void> {
  if (!activeSerialPort) return;
  try {
    await activeSerialPort.close();
  } catch {
    // ignore
  } finally {
    activeSerialPort = null;
    openBaudRate = null;
  }
}

async function ensureActivePort(baudRate = 9600): Promise<WebSerialPortLike> {
  if (!isWebSerialSupported()) {
    throw new Error('USB Serial API is not supported in this browser.');
  }

  if (!activeSerialPort) {
    const ports = await (navigator as unknown as NavigatorWithSerial).serial!.getPorts();
    if (ports && ports.length > 0) {
      activeSerialPort = ports[0];
    }
  }

  if (!activeSerialPort) {
    throw new Error('No USB Serial cash drawer or printer connected yet.');
  }

  if (!activeSerialPort.writable || openBaudRate !== baudRate) {
    if (activeSerialPort.writable && openBaudRate !== baudRate) {
      try {
        await activeSerialPort.close();
      } catch {
        // ignore
      }
    }
    await activeSerialPort.open({ baudRate });
    openBaudRate = baudRate;
  }

  return activeSerialPort;
}

/**
 * Sends standard ESC/POS drawer kick pulses (Pin 2 + Pin 5) plus 0x07 trigger byte
 * used by USB RJ11 cash drawer trigger adapters (DT-100U / FTDI / CH340) and serial printers.
 */
export async function kickCashDrawerSerial(baudRate = 9600): Promise<void> {
  const port = await ensureActivePort(baudRate);
  if (!port.writable) {
    throw new Error('Cash drawer serial port is not writable.');
  }
  const writer = port.writable.getWriter();
  try {
    // ESC p m t1 t2 -> Pin 2 (m=0), then Pin 5 (m=1), plus BEL (0x07) for USB trigger relays
    const kickPayload = new Uint8Array([
      0x1b, 0x70, 0x00, 0x19, 0xfa, // ESC p 0 25 250 (Pin 2)
      0x1b, 0x70, 0x01, 0x19, 0xfa, // ESC p 1 25 250 (Pin 5)
      0x07, // Simple trigger pulse
    ]);
    await writer.write(kickPayload);
  } finally {
    writer.releaseLock();
  }
}

/**
 * Plays a gentle offline Web Audio confirmation tone on scan / checkout without needing sound files.
 */
export function playPosBeep(kind: 'scan' | 'error' | 'checkout' = 'scan'): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    const now = ctx.currentTime;
    if (kind === 'scan') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1240, now);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
      osc.start(now);
      osc.stop(now + 0.09);
    } else if (kind === 'checkout') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.setValueAtTime(1320, now + 0.07);
      gain.gain.setValueAtTime(0.1, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
      osc.start(now);
      osc.stop(now + 0.2);
    } else {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(240, now);
      gain.gain.setValueAtTime(0.09, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.start(now);
      osc.stop(now + 0.19);
    }

    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 300);
  } catch {
    // ignore audio block errors
  }
}
