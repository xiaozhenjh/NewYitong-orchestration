import fs from 'fs';
import os from 'os';
import path from 'path';
import { ChildProcess, spawn, spawnSync } from 'child_process';
import { StringDecoder } from 'string_decoder';

export const XINYITONG_BLE_SERVICE = '78797400-1100-4a8e-9b2d-3f6c8a100001';
export const XINYITONG_BLE_TX_CHAR = '78797400-1100-4a8e-9b2d-3f6c8a100002';
export const XINYITONG_BLE_RX_CHAR = '78797400-1100-4a8e-9b2d-3f6c8a100003';
export const XINYITONG_SPP_SERVICE_CLASS = '78797400-1100-4a8e-9b2d-3f6c8a100011';

const BLE_NOTIFY_CHUNK_BYTES = 20;
const RFCOMM_CHUNK_BYTES = 256;
const BLE_NOTIFY_DELAY_MS = 6;
const MAX_PENDING_TX_CHUNKS = 3200;

export interface BlePeripheralSupport {
  supported: boolean;
  platform: string;
  reason: string | null;
}

export interface BlePeripheralStatus {
  active: boolean;
  bleActive: boolean;
  rfcommActive: boolean;
  supported: boolean;
  supportReason: string | null;
  localName: string;
  connectedClients: number;
  error: string | null;
  platform: string;
}

export interface BlePeripheralPacket {
  v?: number;
  msgId?: string;
  originId?: string;
  type?: string;
  payload?: Record<string, unknown>;
}

function resolveWindowsPowerShell(): string | null {
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const candidate = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  if (fs.existsSync(candidate)) return candidate;
  const probe = spawnSync('where', ['powershell.exe'], { encoding: 'utf8' });
  if (probe.status === 0 && probe.stdout?.trim()) {
    return probe.stdout.trim().split(/\r?\n/)[0].trim();
  }
  return null;
}

function resolvePython3(): string | null {
  for (const candidate of ['/usr/bin/python3', '/usr/local/bin/python3']) {
    if (fs.existsSync(candidate)) return candidate;
  }
  const probe = spawnSync('which', ['python3'], { encoding: 'utf8' });
  if (probe.status === 0 && probe.stdout?.trim()) {
    return probe.stdout.trim().split(/\r?\n/)[0].trim();
  }
  return null;
}

export function checkBlePeripheralSupport(): BlePeripheralSupport {
  const platform = process.platform;

  if (platform === 'linux') {
    let hasAdapter = false;
    try {
      if (fs.existsSync('/sys/class/bluetooth')) {
        const entries = fs.readdirSync('/sys/class/bluetooth');
        hasAdapter = entries.some((name) => /^hci\d+$/i.test(name));
      }
    } catch {
      hasAdapter = false;
    }
    if (!hasAdapter) {
      return {
        supported: false,
        platform,
        reason: '当前主机未检测到蓝牙硬件适配器，无法发起物理 BLE 广播',
      };
    }
    if (!resolvePython3()) {
      return {
        supported: false,
        platform,
        reason: '未检测到 Python 3，无法注册 Linux BlueZ GATT 服务',
      };
    }
    return { supported: true, platform, reason: null };
  }

  if (platform === 'win32') {
    if (!resolveWindowsPowerShell()) {
      return {
        supported: false,
        platform,
        reason: '未找到 Windows PowerShell，无法调用系统 BLE 外设接口',
      };
    }
    return { supported: true, platform, reason: null };
  }

  if (platform === 'darwin') {
    if (!fs.existsSync('/usr/bin/swift')) {
      return {
        supported: false,
        platform,
        reason: '未找到 Swift 运行环境 (/usr/bin/swift)，无法开启 CoreBluetooth 广播',
      };
    }
    return { supported: true, platform, reason: null };
  }

  return {
    supported: false,
    platform,
    reason: `当前平台 (${platform}) 暂不支持主机 BLE 广播`,
  };
}

function buildWindowsPowerShellScript(): string {
  return `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and
  $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]
$asTaskAction = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and
  $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'
})[0]

function Await-WinRt([object]$WinRtTask, [Type]$ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}

function Await-WinRtAction([object]$WinRtAction) {
  $netTask = $asTaskAction.Invoke($null, @($WinRtAction))
  $netTask.Wait(-1) | Out-Null
}

[Windows.Devices.Bluetooth.BluetoothAdapter, Windows.Devices.Bluetooth, ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Bluetooth.GenericAttributeProfile.GattServiceProvider, Windows.Devices.Bluetooth.GenericAttributeProfile, ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Bluetooth.GenericAttributeProfile.GattLocalCharacteristicParameters, Windows.Devices.Bluetooth.GenericAttributeProfile, ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Bluetooth.GenericAttributeProfile.GattCharacteristicProperties, Windows.Devices.Bluetooth.GenericAttributeProfile, ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Bluetooth.GenericAttributeProfile.GattProtectionLevel, Windows.Devices.Bluetooth.GenericAttributeProfile, ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Bluetooth.GenericAttributeProfile.GattServiceProviderAdvertisingParameters, Windows.Devices.Bluetooth.GenericAttributeProfile, ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Bluetooth.Rfcomm.RfcommServiceProvider, Windows.Devices.Bluetooth, ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Bluetooth.Rfcomm.RfcommServiceId, Windows.Devices.Bluetooth, ContentType=WindowsRuntime] | Out-Null
[Windows.Networking.Sockets.StreamSocketListener, Windows.Networking.Sockets, ContentType=WindowsRuntime] | Out-Null
[Windows.Networking.Sockets.SocketProtectionLevel, Windows.Networking.Sockets, ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.DataWriter, Windows.Storage.Streams, ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType=WindowsRuntime] | Out-Null

$adapter = Await-WinRt ([Windows.Devices.Bluetooth.BluetoothAdapter]::GetDefaultAsync()) ([Windows.Devices.Bluetooth.BluetoothAdapter])
if (-not $adapter) {
  [Console]::Out.WriteLine('ERR:未检测到系统蓝牙适配器，请确认 Windows 蓝牙开关已打开')
  [Console]::Out.Flush()
  exit 1
}

$outQueue = New-Object 'System.Collections.Concurrent.ConcurrentQueue[string]'
$rfcommConnQueue = New-Object 'System.Collections.Concurrent.ConcurrentQueue[object]'
$eventState = @{
  outQueue = $outQueue
  rfcommConnQueue = $rfcommConnQueue
  asTaskGeneric = $asTaskGeneric
}

$bleOk = $false
$bleErr = ''
$provider = $null
$txChar = $null
$rxChar = $null

if ($adapter.IsPeripheralRoleSupported) {
  try {
    $svcUuid = [Guid]::Parse('${XINYITONG_BLE_SERVICE}')
    $txUuid  = [Guid]::Parse('${XINYITONG_BLE_TX_CHAR}')
    $rxUuid  = [Guid]::Parse('${XINYITONG_BLE_RX_CHAR}')

    $svcRes = Await-WinRt ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattServiceProvider]::CreateAsync($svcUuid)) ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattServiceProviderResult])
    if ($svcRes.Error.ToString() -ne 'Success') {
      throw "GattServiceProvider Error: $($svcRes.Error)"
    }
    $provider = $svcRes.ServiceProvider

    $txParams = New-Object Windows.Devices.Bluetooth.GenericAttributeProfile.GattLocalCharacteristicParameters
    $txParams.CharacteristicProperties = ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattCharacteristicProperties]::Notify -bor [Windows.Devices.Bluetooth.GenericAttributeProfile.GattCharacteristicProperties]::Read)
    $txParams.ReadProtectionLevel = [Windows.Devices.Bluetooth.GenericAttributeProfile.GattProtectionLevel]::Plain
    $txRes = Await-WinRt ($provider.Service.CreateCharacteristicAsync($txUuid, $txParams)) ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattLocalCharacteristicResult])
    if ($txRes.Error.ToString() -ne 'Success') {
      throw "Create TX Error: $($txRes.Error)"
    }
    $txChar = $txRes.Characteristic

    $rxParams = New-Object Windows.Devices.Bluetooth.GenericAttributeProfile.GattLocalCharacteristicParameters
    $rxParams.CharacteristicProperties = ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattCharacteristicProperties]::Write -bor [Windows.Devices.Bluetooth.GenericAttributeProfile.GattCharacteristicProperties]::WriteWithoutResponse)
    $rxParams.WriteProtectionLevel = [Windows.Devices.Bluetooth.GenericAttributeProfile.GattProtectionLevel]::Plain
    $rxRes = Await-WinRt ($provider.Service.CreateCharacteristicAsync($rxUuid, $rxParams)) ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattLocalCharacteristicResult])
    if ($rxRes.Error.ToString() -ne 'Success') {
      throw "Create RX Error: $($rxRes.Error)"
    }
    $rxChar = $rxRes.Characteristic

    Register-ObjectEvent -InputObject $txChar -EventName SubscribedClientsChanged -MessageData $eventState -Action {
      try {
        $Event.MessageData.outQueue.Enqueue("BLECLIENTS:$($Event.Sender.SubscribedClients.Count)")
      } catch {}
    } | Out-Null

    Register-ObjectEvent -InputObject $txChar -EventName ReadRequested -MessageData $eventState -Action {
      try {
        $evArgs = $Event.SourceEventArgs
        $deferral = $evArgs.GetDeferral()
        $asTask = $Event.MessageData.asTaskGeneric.MakeGenericMethod([Windows.Devices.Bluetooth.GenericAttributeProfile.GattReadRequest])
        $reqTask = $asTask.Invoke($null, @($evArgs.GetRequestAsync()))
        $reqTask.Wait(-1) | Out-Null
        $req = $reqTask.Result
        if ($req) {
          $writer = New-Object Windows.Storage.Streams.DataWriter
          $req.RespondWithValue($writer.DetachBuffer())
        }
        $deferral.Complete()
      } catch {}
    } | Out-Null

    Register-ObjectEvent -InputObject $rxChar -EventName WriteRequested -MessageData $eventState -Action {
      try {
        $evArgs = $Event.SourceEventArgs
        $deferral = $evArgs.GetDeferral()
        $asTask = $Event.MessageData.asTaskGeneric.MakeGenericMethod([Windows.Devices.Bluetooth.GenericAttributeProfile.GattWriteRequest])
        $reqTask = $asTask.Invoke($null, @($evArgs.GetRequestAsync()))
        $reqTask.Wait(-1) | Out-Null
        $req = $reqTask.Result
        if ($req -and $req.Value) {
          $reader = [Windows.Storage.Streams.DataReader]::FromBuffer($req.Value)
          $len = $req.Value.Length
          if ($len -gt 0) {
            $bytes = New-Object byte[] $len
            $reader.ReadBytes($bytes)
            $b64 = [Convert]::ToBase64String($bytes)
            $Event.MessageData.outQueue.Enqueue("RX:$b64")
          }
          if ($req.Option.ToString() -eq 'WriteWithResponse') {
            $req.Respond()
          }
        }
        $deferral.Complete()
      } catch {}
    } | Out-Null

    $advParams = New-Object Windows.Devices.Bluetooth.GenericAttributeProfile.GattServiceProviderAdvertisingParameters
    $advParams.IsConnectable = $true
    $advParams.IsDiscoverable = $true
    $provider.StartAdvertising($advParams)
    $advStatus = $provider.AdvertisementStatus.ToString()
    if ($advStatus -eq 'Aborted' -or $advStatus -eq 'Stopped') {
      throw "GattServiceProvider AdvertisementStatus=$advStatus"
    }
    $bleOk = $true
  } catch {
    $bleErr = $_.Exception.Message
    try { if ($provider) { $provider.StopAdvertising() } } catch {}
    $provider = $null
  }
} else {
  $bleErr = '蓝牙网卡不支持 BLE 外设广播角色'
}

$rfcommOk = $false
$rfcommErr = ''
$rfcommProvider = $null
$rfcommListener = $null

if ($adapter.IsClassicSupported) {
  try {
    $rfcommId = [Windows.Devices.Bluetooth.Rfcomm.RfcommServiceId]::FromUuid([Guid]::Parse('${XINYITONG_SPP_SERVICE_CLASS}'))
    $rfcommProvider = Await-WinRt ([Windows.Devices.Bluetooth.Rfcomm.RfcommServiceProvider]::CreateAsync($rfcommId)) ([Windows.Devices.Bluetooth.Rfcomm.RfcommServiceProvider])
    if (-not $rfcommProvider) {
      throw 'RfcommServiceProvider.CreateAsync returned null'
    }
    $rfcommListener = New-Object Windows.Networking.Sockets.StreamSocketListener
    Register-ObjectEvent -InputObject $rfcommListener -EventName ConnectionReceived -MessageData $eventState -Action {
      try {
        if ($Event.SourceEventArgs -and $Event.SourceEventArgs.Socket) {
          $Event.MessageData.rfcommConnQueue.Enqueue($Event.SourceEventArgs.Socket)
        }
      } catch {}
    } | Out-Null

    Await-WinRtAction ($rfcommListener.BindServiceNameAsync($rfcommProvider.ServiceId.AsString(), [Windows.Networking.Sockets.SocketProtectionLevel]::BluetoothEncryptionAllowNullAuthentication))

    $sdpWriter = New-Object Windows.Storage.Streams.DataWriter
    $nameBytes = [System.Text.Encoding]::UTF8.GetBytes('XinYiTong')
    $sdpWriter.WriteByte(0x25)
    $sdpWriter.WriteByte([byte]$nameBytes.Length)
    $sdpWriter.WriteBytes($nameBytes)
    $rfcommProvider.SdpRawAttributes.Add([uint32]0x0100, $sdpWriter.DetachBuffer())

    $rfcommProvider.StartAdvertising($rfcommListener, $true)
    $rfcommOk = $true
  } catch {
    $rfcommErr = $_.Exception.Message
    try { if ($rfcommProvider) { $rfcommProvider.StopAdvertising() } } catch {}
    try { if ($rfcommListener) { $rfcommListener.Dispose() } } catch {}
    $rfcommProvider = $null
    $rfcommListener = $null
  }
} else {
  $rfcommErr = '蓝牙网卡不支持经典 RFCOMM 串口'
}

if (-not $bleOk -and -not $rfcommOk) {
  [Console]::Out.WriteLine("ERR:无法启动蓝牙服务 (BLE: $bleErr; SPP: $rfcommErr)")
  [Console]::Out.Flush()
  exit 1
}

$bleFlag = if ($bleOk) { 1 } else { 0 }
$rfcommFlag = if ($rfcommOk) { 1 } else { 0 }
[Console]::Out.WriteLine("CAPS:ble=$bleFlag,rfcomm=$rfcommFlag")

$hostName = $env:COMPUTERNAME
if (-not $hostName) { $hostName = 'XinYiTong' }
[Console]::Out.WriteLine("READY:$hostName")
[Console]::Out.Flush()

$bleClients = 0
$rfcommSockets = New-Object 'System.Collections.Generic.List[object]'
$readTask = [Console]::In.ReadLineAsync()

function Emit-ClientTotal {
  $total = $bleClients + $rfcommSockets.Count
  [Console]::Out.WriteLine("CLIENTS:$total")
  [Console]::Out.Flush()
}

try {
  while ($true) {
    $msg = $null
    while ($outQueue.TryDequeue([ref]$msg)) {
      if ($msg.StartsWith('BLECLIENTS:')) {
        $bleClients = [int]$msg.Substring(11)
        Emit-ClientTotal
      } else {
        [Console]::Out.WriteLine($msg)
        [Console]::Out.Flush()
      }
    }

    $newSock = $null
    while ($rfcommConnQueue.TryDequeue([ref]$newSock)) {
      try {
        $inStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($newSock.InputStream)
        $outStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForWrite($newSock.OutputStream)
        $buf = New-Object byte[] 4096
        $sockEntry = @{
          socket = $newSock
          inStream = $inStream
          outStream = $outStream
          buf = $buf
          readTask = $inStream.ReadAsync($buf, 0, $buf.Length)
        }
        $rfcommSockets.Add($sockEntry)
        Emit-ClientTotal
      } catch {}
    }

    for ($idx = $rfcommSockets.Count - 1; $idx -ge 0; $idx--) {
      $entry = $rfcommSockets[$idx]
      if ($entry.readTask.IsCompleted) {
        $closed = $false
        try {
          $count = $entry.readTask.Result
          if ($count -gt 0) {
            $slice = New-Object byte[] $count
            [Array]::Copy($entry.buf, 0, $slice, 0, $count)
            $b64 = [Convert]::ToBase64String($slice)
            [Console]::Out.WriteLine("RX:$b64")
            [Console]::Out.Flush()
            $entry.readTask = $entry.inStream.ReadAsync($entry.buf, 0, $entry.buf.Length)
          } else {
            $closed = $true
          }
        } catch {
          $closed = $true
        }
        if ($closed) {
          try { $entry.socket.Dispose() } catch {}
          $rfcommSockets.RemoveAt($idx)
          Emit-ClientTotal
        }
      }
    }

    if ($readTask.IsCompleted) {
      $line = $readTask.Result
      if ($null -eq $line) { break }
      if ($line.StartsWith('TX:')) {
        try {
          $rawBytes = [Convert]::FromBase64String($line.Substring(3))
          if ($rawBytes.Length -gt 0) {
            if ($bleOk -and $txChar -and $txChar.SubscribedClients.Count -gt 0) {
              $writer = New-Object Windows.Storage.Streams.DataWriter
              $writer.WriteBytes($rawBytes)
              $buf = $writer.DetachBuffer()
              $null = $txChar.NotifyValueAsync($buf)
            }
            for ($idx = $rfcommSockets.Count - 1; $idx -ge 0; $idx--) {
              try {
                $rfcommSockets[$idx].outStream.Write($rawBytes, 0, $rawBytes.Length)
                $rfcommSockets[$idx].outStream.Flush()
              } catch {
                try { $rfcommSockets[$idx].socket.Dispose() } catch {}
                $rfcommSockets.RemoveAt($idx)
                Emit-ClientTotal
              }
            }
          }
        } catch {}
      } elseif ($line -eq 'STOP') {
        break
      }
      $readTask = [Console]::In.ReadLineAsync()
    }
    Start-Sleep -Milliseconds 8
  }
} finally {
  foreach ($entry in $rfcommSockets) {
    try { $entry.socket.Dispose() } catch {}
  }
  try { if ($provider) { $provider.StopAdvertising() } } catch {}
  try { if ($rfcommProvider) { $rfcommProvider.StopAdvertising() } } catch {}
  try { if ($rfcommListener) { $rfcommListener.Dispose() } } catch {}
}
`;
}

function buildLinuxPythonScript(localName: string): string {
  const safeName = localName.replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 20) || 'XinYiTong';
  return `
import base64
import sys

try:
  import dbus
  import dbus.exceptions
  import dbus.mainloop.glib
  import dbus.service
  from gi.repository import GLib
except Exception as exc:
  sys.stdout.write(f"ERR:Linux 蓝牙服务缺少 python3-dbus 或 python3-gi ({exc})\\n")
  sys.stdout.flush()
  sys.exit(1)

BLUEZ_SERVICE = 'org.bluez'
ADAPTER_IFACE = 'org.bluez.Adapter1'
GATT_MANAGER_IFACE = 'org.bluez.GattManager1'
LE_ADV_MANAGER_IFACE = 'org.bluez.LEAdvertisingManager1'
DBUS_OM_IFACE = 'org.freedesktop.DBus.ObjectManager'
DBUS_PROP_IFACE = 'org.freedesktop.DBus.Properties'
GATT_SERVICE_IFACE = 'org.bluez.GattService1'
GATT_CHRC_IFACE = 'org.bluez.GattCharacteristic1'
LE_ADVERTISEMENT_IFACE = 'org.bluez.LEAdvertisement1'

SERVICE_UUID = '${XINYITONG_BLE_SERVICE}'
TX_UUID = '${XINYITONG_BLE_TX_CHAR}'
RX_UUID = '${XINYITONG_BLE_RX_CHAR}'
LOCAL_NAME = ${JSON.stringify(safeName)}

class Application(dbus.service.Object):
  def __init__(self, bus):
    self.path = '/org/xinyitong/ble'
    self.services = []
    dbus.service.Object.__init__(self, bus, self.path)

  def get_path(self):
    return dbus.ObjectPath(self.path)

  def add_service(self, service):
    self.services.append(service)

  @dbus.service.method(DBUS_OM_IFACE, out_signature='a{oa{sa{sv}}}')
  def GetManagedObjects(self):
    response = {}
    for service in self.services:
      response[service.get_path()] = service.get_properties()
      for chrc in service.characteristics:
        response[chrc.get_path()] = chrc.get_properties()
    return response

class Service(dbus.service.Object):
  def __init__(self, bus, index, uuid, primary):
    self.path = f'/org/xinyitong/ble/service{index}'
    self.bus = bus
    self.uuid = uuid
    self.primary = primary
    self.characteristics = []
    dbus.service.Object.__init__(self, bus, self.path)

  def get_path(self):
    return dbus.ObjectPath(self.path)

  def get_properties(self):
    return {
      GATT_SERVICE_IFACE: {
        'UUID': self.uuid,
        'Primary': self.primary,
        'Characteristics': dbus.Array([c.get_path() for c in self.characteristics], signature='o')
      }
    }

  def add_characteristic(self, chrc):
    self.characteristics.append(chrc)

class Characteristic(dbus.service.Object):
  def __init__(self, bus, index, uuid, flags, service):
    self.path = f'{service.path}/char{index}'
    self.bus = bus
    self.uuid = uuid
    self.service = service
    self.flags = flags
    self.notifying = False
    dbus.service.Object.__init__(self, bus, self.path)

  def get_path(self):
    return dbus.ObjectPath(self.path)

  def get_properties(self):
    return {
      GATT_CHRC_IFACE: {
        'Service': self.service.get_path(),
        'UUID': self.uuid,
        'Flags': self.flags,
      }
    }

  @dbus.service.method(DBUS_PROP_IFACE, in_signature='s', out_signature='a{sv}')
  def GetAll(self, interface):
    if interface != GATT_CHRC_IFACE:
      raise dbus.exceptions.DBusException('org.freedesktop.DBus.Error.InvalidArgs')
    return self.get_properties()[GATT_CHRC_IFACE]

  @dbus.service.signal(DBUS_PROP_IFACE, signature='sa{sv}as')
  def PropertiesChanged(self, interface, changed, invalidated):
    pass

  @dbus.service.method(GATT_CHRC_IFACE, in_signature='a{sv}', out_signature='ay')
  def ReadValue(self, options):
    return []

  @dbus.service.method(GATT_CHRC_IFACE, in_signature='aya{sv}')
  def WriteValue(self, value, options):
    raw = bytes([int(b) for b in value])
    if raw:
      b64 = base64.b64encode(raw).decode('ascii')
      sys.stdout.write(f"RX:{b64}\\n")
      sys.stdout.flush()

  @dbus.service.method(GATT_CHRC_IFACE)
  def StartNotify(self):
    self.notifying = True
    sys.stdout.write("CLIENTS:1\\n")
    sys.stdout.flush()

  @dbus.service.method(GATT_CHRC_IFACE)
  def StopNotify(self):
    self.notifying = False
    sys.stdout.write("CLIENTS:0\\n")
    sys.stdout.flush()

  def send_bytes(self, raw_bytes):
    if not self.notifying:
      return
    arr = dbus.Array([dbus.Byte(b) for b in raw_bytes], signature='y')
    self.PropertiesChanged(GATT_CHRC_IFACE, {'Value': arr}, [])

class Advertisement(dbus.service.Object):
  def __init__(self, bus):
    self.path = '/org/xinyitong/ble/adv0'
    dbus.service.Object.__init__(self, bus, self.path)

  def get_path(self):
    return dbus.ObjectPath(self.path)

  @dbus.service.method(DBUS_PROP_IFACE, in_signature='s', out_signature='a{sv}')
  def GetAll(self, interface):
    if interface != LE_ADVERTISEMENT_IFACE:
      raise dbus.exceptions.DBusException('org.freedesktop.DBus.Error.InvalidArgs')
    return {
      'Type': 'peripheral',
      'ServiceUUIDs': dbus.Array([SERVICE_UUID], signature='s'),
      'LocalName': dbus.String(LOCAL_NAME),
      'Includes': dbus.Array(['tx-power'], signature='s'),
    }

  @dbus.service.method(LE_ADVERTISEMENT_IFACE)
  def Release(self):
    pass

def find_adapter(bus):
  om = dbus.Interface(bus.get_object(BLUEZ_SERVICE, '/'), DBUS_OM_IFACE)
  objects = om.GetManagedObjects()
  for path_key, ifaces in objects.items():
    if GATT_MANAGER_IFACE in ifaces and LE_ADV_MANAGER_IFACE in ifaces:
      return path_key
  return None

def main():
  dbus.mainloop.glib.DBusGMainLoop(set_as_default=True)
  bus = dbus.SystemBus()
  adapter_path = find_adapter(bus)
  if not adapter_path:
    sys.stdout.write("ERR:未找到支持 BLE GATT 广播的 BlueZ 蓝牙适配器\\n")
    sys.stdout.flush()
    sys.exit(1)

  adapter_props = dbus.Interface(bus.get_object(BLUEZ_SERVICE, adapter_path), DBUS_PROP_IFACE)
  try:
    adapter_props.Set(ADAPTER_IFACE, 'Powered', dbus.Boolean(1))
  except Exception:
    pass

  app = Application(bus)
  svc = Service(bus, 0, SERVICE_UUID, True)
  tx_char = Characteristic(bus, 0, TX_UUID, ['notify', 'read'], svc)
  rx_char = Characteristic(bus, 1, RX_UUID, ['write', 'write-without-response'], svc)
  svc.add_characteristic(tx_char)
  svc.add_characteristic(rx_char)
  app.add_service(svc)
  adv = Advertisement(bus)

  gatt_mgr = dbus.Interface(bus.get_object(BLUEZ_SERVICE, adapter_path), GATT_MANAGER_IFACE)
  adv_mgr = dbus.Interface(bus.get_object(BLUEZ_SERVICE, adapter_path), LE_ADV_MANAGER_IFACE)
  mainloop = GLib.MainLoop()

  def on_stdin(source, condition):
    if condition & (GLib.IO_HUP | GLib.IO_ERR):
      mainloop.quit()
      return False
    line = source.readline()
    if not line:
      mainloop.quit()
      return False
    line = line.strip()
    if line.startswith('TX:'):
      try:
        raw = base64.b64decode(line[3:])
        tx_char.send_bytes(raw)
      except Exception:
        pass
    elif line == 'STOP':
      mainloop.quit()
      return False
    return True

  GLib.io_add_watch(sys.stdin, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, on_stdin)

  def on_ready():
    sys.stdout.write(f"READY:{LOCAL_NAME}\\n")
    sys.stdout.flush()

  def on_err(err):
    sys.stdout.write(f"ERR:BlueZ 广播注册失败 ({err})\\n")
    sys.stdout.flush()
    mainloop.quit()

  gatt_mgr.RegisterApplication(
    app.get_path(),
    {},
    reply_handler=lambda: adv_mgr.RegisterAdvertisement(
      adv.get_path(), {}, reply_handler=on_ready, error_handler=on_err
    ),
    error_handler=on_err,
  )

  try:
    mainloop.run()
  finally:
    try:
      adv_mgr.UnregisterAdvertisement(adv.get_path())
    except Exception:
      pass
    try:
      gatt_mgr.UnregisterApplication(app.get_path())
    except Exception:
      pass

if __name__ == '__main__':
  main()
`;
}

function buildMacSwiftScript(localName: string): string {
  const safeName = localName.replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 20) || 'XinYiTong';
  return `
import Foundation
import CoreBluetooth

let SERVICE_UUID = CBUUID(string: "${XINYITONG_BLE_SERVICE}")
let TX_UUID = CBUUID(string: "${XINYITONG_BLE_TX_CHAR}")
let RX_UUID = CBUUID(string: "${XINYITONG_BLE_RX_CHAR}")
let LOCAL_NAME = ${JSON.stringify(safeName)}

func emit(_ line: String) {
  print(line)
  fflush(stdout)
}

final class PeripheralHost: NSObject, CBPeripheralManagerDelegate {
  var manager: CBPeripheralManager!
  var txChar: CBMutableCharacteristic!
  var rxChar: CBMutableCharacteristic!
  var subscribedCount = 0
  var pendingQueue: [Data] = []

  override init() {
    super.init()
    self.manager = CBPeripheralManager(delegate: self, queue: .main)
  }

  func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
    switch peripheral.state {
    case .poweredOn:
      txChar = CBMutableCharacteristic(
        type: TX_UUID,
        properties: [.notify, .read],
        value: nil,
        permissions: [.readable]
      )
      rxChar = CBMutableCharacteristic(
        type: RX_UUID,
        properties: [.write, .writeWithoutResponse],
        value: nil,
        permissions: [.writeable]
      )
      let service = CBMutableService(type: SERVICE_UUID, primary: true)
      service.characteristics = [txChar, rxChar]
      manager.removeAllServices()
      manager.add(service)
    case .poweredOff:
      emit("ERR:系统蓝牙未开启，请在 macOS 设置中开启蓝牙")
      exit(1)
    case .unauthorized:
      emit("ERR:未授予蓝牙权限，请在 macOS 隐私设置中允许终端访问蓝牙")
      exit(1)
    case .unsupported:
      emit("ERR:当前 Mac 设备不支持 BLE 外设广播")
      exit(1)
    default:
      break
    }
  }

  func peripheralManager(_ peripheral: CBPeripheralManager, didAdd service: CBService, error: Error?) {
    if let error = error {
      emit("ERR:添加 BLE GATT 服务失败: \\(error.localizedDescription)")
      exit(1)
    }
    manager.startAdvertising([
      CBAdvertisementDataLocalNameKey: LOCAL_NAME,
      CBAdvertisementDataServiceUUIDsKey: [SERVICE_UUID],
    ])
  }

  func peripheralManagerDidStartAdvertising(_ peripheral: CBPeripheralManager, error: Error?) {
    if let error = error {
      emit("ERR:启动 BLE 广播失败: \\(error.localizedDescription)")
      exit(1)
    }
    emit("READY:\\(LOCAL_NAME)")
  }

  func peripheralManager(_ peripheral: CBPeripheralManager, central: CBCentral, didSubscribeTo characteristic: CBCharacteristic) {
    subscribedCount += 1
    emit("CLIENTS:\\(subscribedCount)")
  }

  func peripheralManager(_ peripheral: CBPeripheralManager, central: CBCentral, didUnsubscribeFrom characteristic: CBCharacteristic) {
    subscribedCount = max(0, subscribedCount - 1)
    emit("CLIENTS:\\(subscribedCount)")
  }

  func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveWrite requests: [CBATTRequest]) {
    for req in requests {
      if let data = req.value, !data.isEmpty {
        emit("RX:\\(data.base64EncodedString())")
      }
      manager.respond(to: req, withResult: .success)
    }
  }

  func enqueueTx(_ data: Data) {
    pendingQueue.append(data)
    flushTx()
  }

  func flushTx() {
    while !pendingQueue.isEmpty {
      let chunk = pendingQueue[0]
      let ok = manager.updateValue(chunk, for: txChar, onSubscribedCentrals: nil)
      if !ok {
        break
      }
      pendingQueue.removeFirst()
    }
  }

  func peripheralManagerIsReady(toUpdateSubscribers peripheral: CBPeripheralManager) {
    flushTx()
  }
}

let host = PeripheralHost()

DispatchQueue.global(qos: .userInitiated).async {
  while let line = readLine() {
    if line.hasPrefix("TX:") {
      let b64 = String(line.dropFirst(3))
      if let data = Data(base64Encoded: b64) {
        DispatchQueue.main.async {
          host.enqueueTx(data)
        }
      }
    } else if line == "STOP" {
      DispatchQueue.main.async {
        host.manager.stopAdvertising()
        exit(0)
      }
    }
  }
  DispatchQueue.main.async {
    host.manager.stopAdvertising()
    exit(0)
  }
}

RunLoop.main.run()
`;
}

export function decodeBase64ChunkStream(
  decoder: StringDecoder,
  rxLineBuffer: string,
  b64Chunk: string,
  onPacket: (pkt: BlePeripheralPacket) => void
): string {
  const bytes = Buffer.from(b64Chunk, 'base64');
  if (bytes.length === 0) return rxLineBuffer;
  const text = decoder.write(bytes);
  let nextBuf = rxLineBuffer + text;
  if (nextBuf.length > 262144) {
    nextBuf = nextBuf.slice(-8192);
  }
  let nl = nextBuf.indexOf('\n');
  while (nl !== -1) {
    const line = nextBuf.slice(0, nl).trim();
    nextBuf = nextBuf.slice(nl + 1);
    if (line) {
      try {
        const parsed = JSON.parse(line) as BlePeripheralPacket;
        if (parsed && typeof parsed.type === 'string') {
          onPacket(parsed);
        }
      } catch {
        // Ignore partial or malformed line
      }
    }
    nl = nextBuf.indexOf('\n');
  }
  return nextBuf;
}

export class HostBlePeripheralBridge {
  private child: ChildProcess | null = null;
  private active = false;
  private bleActive = false;
  private rfcommActive = false;
  private localName = 'XinYiTong';
  private connectedClients = 0;
  private error: string | null = null;
  private stdoutLineBuf = '';
  private rxDecoder = new StringDecoder('utf8');
  private rxLineBuffer = '';
  private txChain: Promise<void> = Promise.resolve();
  private pendingTxChunks = 0;
  private tempSwiftPath: string | null = null;

  private readonly onPacket: (pkt: BlePeripheralPacket) => void;
  private readonly onClientSubscribed: () => void;

  constructor(opts: {
    onPacket: (pkt: BlePeripheralPacket) => void;
    onClientSubscribed: () => void;
  }) {
    this.onPacket = opts.onPacket;
    this.onClientSubscribed = opts.onClientSubscribed;
  }

  getStatus(): BlePeripheralStatus {
    const support = checkBlePeripheralSupport();
    return {
      active: this.active,
      bleActive: this.bleActive,
      rfcommActive: this.rfcommActive,
      supported: support.supported,
      supportReason: support.reason,
      localName: this.localName,
      connectedClients: this.connectedClients,
      error: this.error,
      platform: support.platform,
    };
  }

  isActive(): boolean {
    return this.active;
  }

  async start(preferredName = 'XinYiTong'): Promise<{
    ok: boolean;
    status: BlePeripheralStatus;
    error?: string;
  }> {
    if (this.active && this.child) {
      return { ok: true, status: this.getStatus() };
    }

    const support = checkBlePeripheralSupport();
    if (!support.supported) {
      this.error = support.reason || '当前主机不支持蓝牙广播';
      return { ok: false, status: this.getStatus(), error: this.error };
    }

    await this.stop();
    this.localName = preferredName.trim() || 'XinYiTong';
    this.error = null;
    this.connectedClients = 0;
    this.bleActive = false;
    this.rfcommActive = false;
    this.stdoutLineBuf = '';
    this.rxDecoder = new StringDecoder('utf8');
    this.rxLineBuffer = '';

    let proc: ChildProcess;
    try {
      if (process.platform === 'win32') {
        const psBin = resolveWindowsPowerShell()!;
        const script = buildWindowsPowerShellScript();
        const encoded = Buffer.from(script, 'utf16le').toString('base64');
        proc = spawn(
          psBin,
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
          { stdio: ['pipe', 'pipe', 'pipe'] }
        );
      } else if (process.platform === 'linux') {
        const pyBin = resolvePython3()!;
        const script = buildLinuxPythonScript(this.localName);
        this.bleActive = true;
        proc = spawn(pyBin, ['-u', '-c', script], { stdio: ['pipe', 'pipe', 'pipe'] });
      } else if (process.platform === 'darwin') {
        const tmpFile = path.join(os.tmpdir(), `xinyitong-ble-${process.pid}.swift`);
        fs.writeFileSync(tmpFile, buildMacSwiftScript(this.localName), 'utf8');
        this.tempSwiftPath = tmpFile;
        this.bleActive = true;
        proc = spawn('/usr/bin/swift', [tmpFile], { stdio: ['pipe', 'pipe', 'pipe'] });
      } else {
        this.error = '当前平台不支持主机蓝牙广播';
        return { ok: false, status: this.getStatus(), error: this.error };
      }
    } catch (err) {
      this.error = err instanceof Error ? err.message : '启动蓝牙广播进程失败';
      return { ok: false, status: this.getStatus(), error: this.error };
    }

    this.child = proc;

    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok: boolean, errMsg?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(startupTimer);
        if (!ok) {
          this.error = errMsg || this.error || '启动蓝牙广播失败';
          this.active = false;
          this.bleActive = false;
          this.rfcommActive = false;
        }
        resolve({ ok, status: this.getStatus(), error: this.error || undefined });
      };

      const startupTimer = setTimeout(() => {
        if (!this.active) {
          void this.stop();
          finish(false, '主机蓝牙广播启动超时，请确认蓝牙适配器已开启');
        }
      }, 9000);

      proc.stdout?.on('data', (chunk: Buffer) => {
        this.stdoutLineBuf += chunk.toString('utf8');
        let nl = this.stdoutLineBuf.indexOf('\n');
        while (nl !== -1) {
          const rawLine = this.stdoutLineBuf.slice(0, nl).trim();
          this.stdoutLineBuf = this.stdoutLineBuf.slice(nl + 1);
          if (rawLine.startsWith('CAPS:')) {
            const capsText = rawLine.slice(5);
            this.bleActive = /ble=1/.test(capsText);
            this.rfcommActive = /rfcomm=1/.test(capsText);
          } else if (rawLine.startsWith('READY:')) {
            const name = rawLine.slice(6).trim();
            if (name) this.localName = name;
            this.active = true;
            this.error = null;
            finish(true);
          } else if (rawLine.startsWith('ERR:')) {
            const msg = rawLine.slice(4).trim() || '主机蓝牙广播启动失败';
            this.error = msg;
            this.active = false;
            finish(false, msg);
          } else if (rawLine.startsWith('CLIENTS:')) {
            const nextCount = Number.parseInt(rawLine.slice(8), 10);
            if (Number.isFinite(nextCount)) {
              const increased = nextCount > this.connectedClients;
              this.connectedClients = Math.max(0, nextCount);
              if (increased) {
                this.onClientSubscribed();
              }
            }
          } else if (rawLine.startsWith('RX:')) {
            const b64 = rawLine.slice(3).trim();
            if (b64) {
              this.rxLineBuffer = decodeBase64ChunkStream(
                this.rxDecoder,
                this.rxLineBuffer,
                b64,
                this.onPacket
              );
            }
          }
          nl = this.stdoutLineBuf.indexOf('\n');
        }
      });

      let stderrTail = '';
      proc.stderr?.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-600);
      });

      proc.on('error', (err) => {
        this.active = false;
        this.bleActive = false;
        this.rfcommActive = false;
        this.child = null;
        this.connectedClients = 0;
        const msg = err.message || '蓝牙广播进程异常';
        this.error = msg;
        finish(false, msg);
      });

      proc.on('close', (code) => {
        if (this.child === proc) {
          this.child = null;
        }
        const wasActive = this.active;
        this.active = false;
        this.bleActive = false;
        this.rfcommActive = false;
        this.connectedClients = 0;
        if (!settled) {
          const msg =
            this.error ||
            (stderrTail.trim()
              ? `蓝牙广播进程退出 (${code ?? 'unknown'}): ${stderrTail.trim().split(/\r?\n/).slice(-1)[0]}`
              : '主机蓝牙广播已停止');
          finish(false, msg);
        } else if (wasActive && code !== 0 && !this.error) {
          this.error = '主机蓝牙广播进程意外退出';
        }
      });
    });
  }

  sendLine(lineWithNewline: string): void {
    if (!this.active || !this.child || !this.child.stdin?.writable) return;
    if (this.connectedClients <= 0) return;

    const buf = Buffer.from(lineWithNewline, 'utf8');
    const chunkSize = this.bleActive ? BLE_NOTIFY_CHUNK_BYTES : RFCOMM_CHUNK_BYTES;
    const chunks: string[] = [];
    for (let offset = 0; offset < buf.length; offset += chunkSize) {
      const slice = buf.subarray(offset, Math.min(buf.length, offset + chunkSize));
      chunks.push(`TX:${slice.toString('base64')}\n`);
    }

    if (this.pendingTxChunks + chunks.length > MAX_PENDING_TX_CHUNKS) {
      return;
    }
    this.pendingTxChunks += chunks.length;

    this.txChain = this.txChain
      .then(async () => {
        for (let i = 0; i < chunks.length; i++) {
          this.pendingTxChunks = Math.max(0, this.pendingTxChunks - 1);
          if (!this.active || !this.child?.stdin?.writable) return;
          this.child.stdin.write(chunks[i]);
          if (this.bleActive && i < chunks.length - 1) {
            await new Promise((r) => setTimeout(r, BLE_NOTIFY_DELAY_MS));
          }
        }
      })
      .catch(() => {
        this.pendingTxChunks = 0;
      });
  }

  async stop(): Promise<void> {
    this.active = false;
    this.bleActive = false;
    this.rfcommActive = false;
    this.connectedClients = 0;
    this.pendingTxChunks = 0;
    const proc = this.child;
    this.child = null;

    if (proc) {
      try {
        if (proc.stdin?.writable) {
          proc.stdin.write('STOP\n');
        }
      } catch {
        // Ignore
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            proc.kill('SIGKILL');
          } catch {
            // Ignore
          }
          resolve();
        }, 400);
        proc.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
        try {
          proc.kill('SIGTERM');
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    }

    if (this.tempSwiftPath) {
      try {
        if (fs.existsSync(this.tempSwiftPath)) fs.unlinkSync(this.tempSwiftPath);
      } catch {
        // Ignore
      }
      this.tempSwiftPath = null;
    }
  }
}
