export type BluetoothConnectionStatus = 'disconnected' | 'connecting' | 'connected';
export type BluetoothTransportKind = 'ble' | 'spp';

export interface BluetoothCapabilities {
  ble: boolean;
  spp: boolean;
  secureContext: boolean;
}

export interface BluetoothLinkState {
  status: BluetoothConnectionStatus;
  transport: BluetoothTransportKind | null;
  deviceName: string | null;
  rttMs: number | null;
  error: string | null;
  capabilities: BluetoothCapabilities;
}

export interface BluetoothPacket {
  v: number;
  msgId: string;
  originId: string;
  type: string;
  payload?: unknown;
}

// XinYiTong BLE UART Service + Nordic UART Service (NUS) + HM-10 Serial
export const XINYITONG_BLE_SERVICE = '78797400-1100-4a8e-9b2d-3f6c8a100001';
export const XINYITONG_BLE_TX_CHAR = '78797400-1100-4a8e-9b2d-3f6c8a100002';
export const XINYITONG_BLE_RX_CHAR = '78797400-1100-4a8e-9b2d-3f6c8a100003';

export const NUS_BLE_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
export const NUS_BLE_RX_CHAR = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
export const NUS_BLE_TX_CHAR = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';

export const HM10_BLE_SERVICE = '0000ffe0-0000-1000-8000-00805f9b34fb';
export const HM10_BLE_CHAR = '0000ffe1-0000-1000-8000-00805f9b34fb';

export const BLUETOOTH_SPP_SERVICE_CLASS = '00001101-0000-1000-8000-00805f9b34fb';
export const XINYITONG_SPP_SERVICE_CLASS = '78797400-1100-4a8e-9b2d-3f6c8a100011';

const BLE_MTU_CHUNK = 20;
const MAX_RX_BUFFER_CHARS = 262144;

interface BleCharacteristicLike extends EventTarget {
  uuid: string;
  value?: DataView;
  properties?: {
    read?: boolean;
    write?: boolean;
    writeWithoutResponse?: boolean;
    notify?: boolean;
    indicate?: boolean;
  };
  startNotifications(): Promise<BleCharacteristicLike>;
  stopNotifications?(): Promise<BleCharacteristicLike>;
  writeValueWithResponse?(value: BufferSource): Promise<void>;
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
  writeValue?(value: BufferSource): Promise<void>;
}

interface BleServiceLike {
  uuid: string;
  getCharacteristic(uuid: string): Promise<BleCharacteristicLike>;
  getCharacteristics?(): Promise<BleCharacteristicLike[]>;
}

interface BleRemoteGattServerLike {
  connected: boolean;
  connect(): Promise<BleRemoteGattServerLike>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<BleServiceLike>;
}

interface BleDeviceLike extends EventTarget {
  id: string;
  name?: string;
  gatt?: BleRemoteGattServerLike;
}

interface SerialPortLike extends EventTarget {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  getInfo?(): { bluetoothServiceClassId?: string | number; usbVendorId?: number; usbProductId?: number };
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
}

type NavigatorWithBt = Omit<Navigator, 'serial'> & {
  bluetooth?: {
    requestDevice(options: {
      filters?: Array<{ services?: string[]; namePrefix?: string }>;
      optionalServices?: string[];
      acceptAllDevices?: boolean;
    }): Promise<BleDeviceLike>;
  };
  serial?: {
    requestPort(options?: {
      filters?: Array<{ bluetoothServiceClassId?: string | number }>;
      allowedBluetoothServiceClassIds?: Array<string | number>;
    }): Promise<SerialPortLike>;
  };
};

export function buildBleScanOptions(): {
  filters: Array<{ services: string[] }>;
  optionalServices: string[];
} {
  return {
    filters: [{ services: [XINYITONG_BLE_SERVICE] }],
    optionalServices: [XINYITONG_BLE_SERVICE],
  };
}

export function buildSppScanOptions(): {
  filters: Array<{ bluetoothServiceClassId: string }>;
  allowedBluetoothServiceClassIds: string[];
} {
  return {
    filters: [{ bluetoothServiceClassId: XINYITONG_SPP_SERVICE_CLASS }],
    allowedBluetoothServiceClassIds: [XINYITONG_SPP_SERVICE_CLASS],
  };
}

export function getBluetoothCapabilities(): BluetoothCapabilities {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return { ble: false, spp: false, secureContext: false };
  }
  const nav = navigator as NavigatorWithBt;
  const secureContext = Boolean(
    window.isSecureContext ||
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1'
  );
  return {
    ble: Boolean(nav.bluetooth && typeof nav.bluetooth.requestDevice === 'function'),
    spp: Boolean(nav.serial && typeof nav.serial.requestPort === 'function'),
    secureContext,
  };
}

export class BluetoothTransport {
  private status: BluetoothConnectionStatus = 'disconnected';
  private transport: BluetoothTransportKind | null = null;
  private deviceName: string | null = null;
  private rttMs: number | null = null;
  private error: string | null = null;

  // BLE GATT handles
  private bleDevice: BleDeviceLike | null = null;
  private bleRxChar: BleCharacteristicLike | null = null;
  private bleTxChar: BleCharacteristicLike | null = null;

  // Bluetooth SPP (Web Serial) handles
  private serialPort: SerialPortLike | null = null;
  private serialReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private serialWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private serialReading = false;

  // Framing & serialized send queue
  private rxBuffer = '';
  private decoder = new TextDecoder();
  private encoder = new TextEncoder();
  private writeChain: Promise<void> = Promise.resolve();
  private connectSessionId = 0;

  private stateListeners = new Set<(state: BluetoothLinkState) => void>();
  private packetListeners = new Set<(packet: BluetoothPacket) => void>();

  getState(): BluetoothLinkState {
    return {
      status: this.status,
      transport: this.transport,
      deviceName: this.deviceName,
      rttMs: this.rttMs,
      error: this.error,
      capabilities: getBluetoothCapabilities(),
    };
  }

  isConnected(): boolean {
    return this.status === 'connected';
  }

  setRttMs(rttMs: number | null): void {
    if (this.rttMs === rttMs) return;
    this.rttMs = rttMs;
    this.emitState();
  }

  subscribeState(listener: (state: BluetoothLinkState) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.getState());
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  subscribePackets(listener: (packet: BluetoothPacket) => void): () => void {
    this.packetListeners.add(listener);
    return () => {
      this.packetListeners.delete(listener);
    };
  }

  private emitState(): void {
    const snap = this.getState();
    for (const listener of this.stateListeners) {
      listener(snap);
    }
  }

  private handleRawChunk(bytes: Uint8Array): void {
    const chunkText = this.decoder.decode(bytes, { stream: true });
    if (!chunkText) return;
    this.rxBuffer += chunkText;
    if (this.rxBuffer.length > MAX_RX_BUFFER_CHARS) {
      this.rxBuffer = this.rxBuffer.slice(-8192);
    }

    let nlIdx = this.rxBuffer.indexOf('\n');
    while (nlIdx !== -1) {
      const line = this.rxBuffer.slice(0, nlIdx).trim();
      this.rxBuffer = this.rxBuffer.slice(nlIdx + 1);
      if (line) {
        try {
          const parsed = JSON.parse(line) as BluetoothPacket;
          if (parsed && typeof parsed.type === 'string') {
            for (const listener of this.packetListeners) {
              listener(parsed);
            }
          }
        } catch {
          // Ignore malformed partial frame
        }
      }
      nlIdx = this.rxBuffer.indexOf('\n');
    }
  }

  private onBleNotify = (event: Event): void => {
    const target = event.target as BleCharacteristicLike | null;
    const value = target?.value;
    if (!value) return;
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    this.handleRawChunk(bytes);
  };

  private onBleDisconnected = (): void => {
    void this.cleanupInternal('蓝牙设备已断开');
  };

  private onSerialDisconnected = (): void => {
    void this.cleanupInternal('蓝牙串口已断开');
  };

  private withTimeout<T>(promise: Promise<T>, ms: number, timeoutMessage: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        reject(new Error(timeoutMessage));
      }, ms);
      promise.then(
        (val) => {
          window.clearTimeout(timer);
          resolve(val);
        },
        (err) => {
          window.clearTimeout(timer);
          reject(err);
        }
      );
    });
  }

  private translateBluetoothError(raw: string): string {
    if (/Connection attempt failed|timeout|超时/i.test(raw)) {
      return 'BLE 连接失败或超时：请确认主机端已开启“主机广播”且当前设备未占用其他蓝牙连接';
    }
    if (/Bluetooth adapter not available|adapter/i.test(raw)) {
      return '未检测到可用蓝牙适配器，请确认系统蓝牙已开启';
    }
    if (/SecurityError|permission|denied/i.test(raw)) {
      return '蓝牙权限被拒绝，请在浏览器权限设置中允许访问蓝牙';
    }
    if (/GATT Server is disconnected|NotSupportedError|unsupported/i.test(raw)) {
      return '设备不支持 GATT 通道或连接已中断';
    }
    if (/No Services|No Characteristics|未发现兼容/i.test(raw)) {
      return '未发现兼容的蓝牙数据服务 (XinYiTong / NUS / FFE0)';
    }
    return raw;
  }

  private async connectGattWithRetry(
    device: BleDeviceLike,
    sessionId: number
  ): Promise<BleRemoteGattServerLike> {
    if (!device.gatt) {
      throw new Error('设备不支持 GATT 通道');
    }

    const attempts = [10000, 8000];
    let lastErr: unknown = null;

    for (let i = 0; i < attempts.length; i++) {
      if (this.connectSessionId !== sessionId) {
        throw new Error('CANCELLED');
      }
      try {
        if (device.gatt.connected) {
          return device.gatt;
        }
        const server = await this.withTimeout(
          device.gatt.connect(),
          attempts[i],
          'Connection attempt failed: timeout'
        );
        if (this.connectSessionId !== sessionId) {
          try {
            server.disconnect();
          } catch {
            // Ignore
          }
          throw new Error('CANCELLED');
        }
        return server;
      } catch (err) {
        lastErr = err;
        try {
          device.gatt.disconnect();
        } catch {
          // Clear stuck pending GATT handle before retry or exit
        }
        const msg = err instanceof Error ? err.message : String(err);
        if (msg === 'CANCELLED' || /cancel|abort/i.test(msg)) {
          throw err;
        }
        if (i < attempts.length - 1) {
          await new Promise((r) => window.setTimeout(r, 350));
        }
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error('Connection attempt failed');
  }

  async connectBle(): Promise<boolean> {
    const caps = getBluetoothCapabilities();
    if (!caps.secureContext) {
      this.error = 'Web Bluetooth 需要 HTTPS 或本地环境';
      this.emitState();
      return false;
    }
    if (!caps.ble) {
      this.error = '当前浏览器不支持 BLE 蓝牙';
      this.emitState();
      return false;
    }

    await this.disconnect();
    const sessionId = ++this.connectSessionId;
    this.status = 'connecting';
    this.transport = 'ble';
    this.error = null;
    this.emitState();

    try {
      const nav = navigator as NavigatorWithBt;
      const device = await nav.bluetooth!.requestDevice(buildBleScanOptions());

      if (this.connectSessionId !== sessionId) {
        return false;
      }

      this.bleDevice = device;
      this.deviceName = device.name || '蓝牙设备';
      device.addEventListener('gattserverdisconnected', this.onBleDisconnected);

      const server = await this.connectGattWithRetry(device, sessionId);

      const resolved = await this.withTimeout(
        this.resolveBleUartChars(server),
        6000,
        '未发现兼容的蓝牙数据服务 (XinYiTong / NUS / FFE0)'
      );
      if (!resolved) {
        throw new Error('未发现兼容的蓝牙数据服务 (XinYiTong / NUS / FFE0)');
      }
      if (this.connectSessionId !== sessionId) {
        return false;
      }

      this.bleTxChar = resolved.txChar;
      this.bleRxChar = resolved.rxChar;

      if (this.bleTxChar) {
        this.bleTxChar.addEventListener('characteristicvaluechanged', this.onBleNotify);
        await this.withTimeout(this.bleTxChar.startNotifications(), 5000, '启用蓝牙通知超时');
      }

      if (this.connectSessionId !== sessionId) {
        return false;
      }

      this.rxBuffer = '';
      this.decoder = new TextDecoder();
      this.status = 'connected';
      this.error = null;
      this.emitState();
      return true;
    } catch (err) {
      if (this.connectSessionId !== sessionId) {
        return false;
      }
      const msg = err instanceof Error ? err.message : String(err);
      const cancelled = msg === 'CANCELLED' || /cancel|abort|NotFoundError/i.test(msg);
      await this.cleanupInternal(cancelled ? null : this.translateBluetoothError(msg));
      return false;
    }
  }

  private async resolveBleUartChars(server: BleRemoteGattServerLike): Promise<{
    rxChar: BleCharacteristicLike;
    txChar: BleCharacteristicLike | null;
  } | null> {
    const candidates: Array<{ svc: string; rx: string; tx: string }> = [
      { svc: XINYITONG_BLE_SERVICE, rx: XINYITONG_BLE_RX_CHAR, tx: XINYITONG_BLE_TX_CHAR },
      { svc: NUS_BLE_SERVICE, rx: NUS_BLE_RX_CHAR, tx: NUS_BLE_TX_CHAR },
      { svc: HM10_BLE_SERVICE, rx: HM10_BLE_CHAR, tx: HM10_BLE_CHAR },
    ];

    for (const c of candidates) {
      try {
        const service = await server.getPrimaryService(c.svc);
        const rxChar = await service.getCharacteristic(c.rx);
        let txChar: BleCharacteristicLike | null = null;
        if (c.tx === c.rx) {
          txChar = rxChar;
        } else {
          try {
            txChar = await service.getCharacteristic(c.tx);
          } catch {
            txChar = null;
          }
        }
        return { rxChar, txChar };
      } catch {
        // Try next GATT service profile
      }
    }
    return null;
  }

  async connectSpp(): Promise<boolean> {
    const caps = getBluetoothCapabilities();
    if (!caps.secureContext) {
      this.error = '蓝牙串口需要 HTTPS 或本地环境';
      this.emitState();
      return false;
    }
    if (!caps.spp) {
      this.error = '当前浏览器不支持蓝牙串口 (Web Serial)';
      this.emitState();
      return false;
    }

    await this.disconnect();
    const sessionId = ++this.connectSessionId;
    this.status = 'connecting';
    this.transport = 'spp';
    this.error = null;
    this.emitState();

    try {
      const nav = navigator as NavigatorWithBt;
      let port: SerialPortLike;
      try {
        port = (await nav.serial!.requestPort(buildSppScanOptions())) as SerialPortLike;
      } catch (err) {
        const errName = err instanceof Error ? err.name : '';
        if (errName !== 'TypeError') {
          throw err;
        }
        // Fallback only when browser Web Serial does not support bluetoothServiceClassId filters
        port = (await nav.serial!.requestPort()) as SerialPortLike;
      }

      if (this.connectSessionId !== sessionId) {
        return false;
      }

      await this.withTimeout(port.open({ baudRate: 115200 }), 8000, '打开蓝牙串口超时');
      if (this.connectSessionId !== sessionId) {
        try {
          await port.close();
        } catch {
          // Ignore
        }
        return false;
      }
      this.serialPort = port;
      const info = port.getInfo?.();
      this.deviceName = info?.bluetoothServiceClassId ? '蓝牙串口 (SPP)' : '串口蓝牙设备';
      port.addEventListener('disconnect', this.onSerialDisconnected);

      if (port.writable) {
        this.serialWriter = port.writable.getWriter();
      }

      this.rxBuffer = '';
      this.decoder = new TextDecoder();
      this.status = 'connected';
      this.error = null;
      this.emitState();

      if (port.readable) {
        this.serialReading = true;
        void this.runSerialReadLoop(port);
      }
      return true;
    } catch (err) {
      if (this.connectSessionId !== sessionId) {
        return false;
      }
      const msg = err instanceof Error ? err.message : String(err);
      const errName = err instanceof Error ? err.name : '';
      if (msg === 'CANCELLED') {
        await this.cleanupInternal(null);
        return false;
      }
      if (errName === 'NotFoundError' || /No port selected/i.test(msg)) {
        await this.cleanupInternal(
          '未选择串口：纯 BLE 设备不会显示在串口列表中（请改用“连接 BLE”）；经典蓝牙串口(SPP)请先在系统蓝牙中完成配对'
        );
        return false;
      }
      const cancelled = /cancel|abort/i.test(msg);
      await this.cleanupInternal(cancelled ? null : this.translateBluetoothError(msg));
      return false;
    }
  }

  private async runSerialReadLoop(port: SerialPortLike): Promise<void> {
    if (!port.readable) return;
    try {
      this.serialReader = port.readable.getReader();
      while (this.serialReading && this.serialReader) {
        const { value, done } = await this.serialReader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          this.handleRawChunk(value);
        }
      }
    } catch {
      // Handled by disconnect cleanup
    } finally {
      if (this.serialReader) {
        try {
          this.serialReader.releaseLock();
        } catch {
          // Ignore
        }
        this.serialReader = null;
      }
      if (this.status === 'connected' && this.transport === 'spp') {
        void this.cleanupInternal('蓝牙串口连接已关闭');
      }
    }
  }

  sendPacket(packet: BluetoothPacket): void {
    if (this.status !== 'connected') return;
    const encoded = this.encoder.encode(`${JSON.stringify(packet)}\n`);

    this.writeChain = this.writeChain
      .then(async () => {
        if (this.status !== 'connected') return;
        if (this.transport === 'ble' && this.bleRxChar) {
          await this.writeBleChunked(this.bleRxChar, encoded);
        } else if (this.transport === 'spp' && this.serialWriter) {
          await this.serialWriter.write(encoded);
        }
      })
      .catch(() => {
        // Ignore transient write errors; disconnect events handle link loss
      });
  }

  private async writeBleChunked(
    char: BleCharacteristicLike,
    data: Uint8Array
  ): Promise<void> {
    const useNoResp = Boolean(
      char.properties?.writeWithoutResponse &&
        typeof char.writeValueWithoutResponse === 'function'
    );
    for (let offset = 0; offset < data.byteLength; offset += BLE_MTU_CHUNK) {
      const slice = data.slice(offset, Math.min(data.byteLength, offset + BLE_MTU_CHUNK));
      if (useNoResp && char.writeValueWithoutResponse) {
        await char.writeValueWithoutResponse(slice);
      } else if (char.writeValueWithResponse) {
        await char.writeValueWithResponse(slice);
      } else if (char.writeValue) {
        await char.writeValue(slice);
      }
      if (offset + BLE_MTU_CHUNK < data.byteLength) {
        await new Promise((r) => window.setTimeout(r, 6));
      }
    }
  }

  async disconnect(): Promise<void> {
    this.connectSessionId += 1;
    await this.cleanupInternal(null);
  }

  private async cleanupInternal(reason: string | null): Promise<void> {
    this.serialReading = false;

    if (this.bleTxChar) {
      this.bleTxChar.removeEventListener('characteristicvaluechanged', this.onBleNotify);
      try {
        await this.bleTxChar.stopNotifications?.();
      } catch {
        // Ignore
      }
      this.bleTxChar = null;
    }
    this.bleRxChar = null;

    if (this.bleDevice) {
      this.bleDevice.removeEventListener('gattserverdisconnected', this.onBleDisconnected);
      try {
        if (this.bleDevice.gatt?.connected) {
          this.bleDevice.gatt.disconnect();
        }
      } catch {
        // Ignore
      }
      this.bleDevice = null;
    }

    if (this.serialReader) {
      try {
        await this.serialReader.cancel();
      } catch {
        // Ignore
      }
      try {
        this.serialReader.releaseLock();
      } catch {
        // Ignore
      }
      this.serialReader = null;
    }

    if (this.serialWriter) {
      try {
        this.serialWriter.releaseLock();
      } catch {
        // Ignore
      }
      this.serialWriter = null;
    }

    if (this.serialPort) {
      this.serialPort.removeEventListener('disconnect', this.onSerialDisconnected);
      try {
        await this.serialPort.close();
      } catch {
        // Ignore
      }
      this.serialPort = null;
    }

    this.rxBuffer = '';
    this.status = 'disconnected';
    this.transport = null;
    this.deviceName = null;
    this.rttMs = null;
    this.error = reason;
    this.emitState();
  }
}

export const bluetoothTransport = new BluetoothTransport();
