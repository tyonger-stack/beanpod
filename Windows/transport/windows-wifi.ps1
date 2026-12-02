$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class BeanpodWlan {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct Parameters {
    public int mode;
    [MarshalAs(UnmanagedType.LPWStr)] public string profile;
    public IntPtr ssid;
    public IntPtr bssid;
    public int bssType;
    public uint flags;
  }
  [DllImport("wlanapi.dll")] public static extern uint WlanOpenHandle(uint version, IntPtr reserved, out uint negotiated, out IntPtr handle);
  [DllImport("wlanapi.dll")] public static extern uint WlanCloseHandle(IntPtr handle, IntPtr reserved);
  [DllImport("wlanapi.dll")] public static extern uint WlanEnumInterfaces(IntPtr handle, IntPtr reserved, out IntPtr list);
  [DllImport("wlanapi.dll")] public static extern void WlanFreeMemory(IntPtr value);
  [DllImport("wlanapi.dll")] public static extern uint WlanQueryInterface(IntPtr handle, ref Guid id, uint opcode, IntPtr reserved, out uint size, out IntPtr data, out uint type);
  [DllImport("wlanapi.dll")] public static extern uint WlanConnect(IntPtr handle, ref Guid id, ref Parameters parameters, IntPtr reserved);
  [DllImport("wlanapi.dll")] public static extern uint WlanDisconnect(IntPtr handle, ref Guid id, IntPtr reserved);
}
'@
function Check([uint32]$code) { if ($code -ne 0) { throw "Windows WLAN error $code" } }
$handle = [IntPtr]::Zero
$version = [uint32]0
Check ([BeanpodWlan]::WlanOpenHandle(2, [IntPtr]::Zero, [ref]$version, [ref]$handle))
function Connection([Guid]$id) {
  $size = [uint32]0; $data = [IntPtr]::Zero; $kind = [uint32]0
  $code = [BeanpodWlan]::WlanQueryInterface($handle, [ref]$id, 7, [IntPtr]::Zero, [ref]$size, [ref]$data, [ref]$kind)
  if ($code -eq 5023) { return @{ profile = $null; ssid = $null; connected = $false } }
  Check $code
  try {
    if ($size -lt 556) { throw 'Invalid WLAN connection attributes' }
    $state = [Runtime.InteropServices.Marshal]::ReadInt32($data, 0)
    $mode = [Runtime.InteropServices.Marshal]::ReadInt32($data, 4)
    $profile = [Runtime.InteropServices.Marshal]::PtrToStringUni([IntPtr]::Add($data, 8), 256).TrimEnd([char]0)
    $length = [Runtime.InteropServices.Marshal]::ReadInt32($data, 520)
    if ($length -lt 0 -or $length -gt 32) { throw 'Invalid WLAN SSID length' }
    $bytes = New-Object byte[] $length
    [Runtime.InteropServices.Marshal]::Copy([IntPtr]::Add($data, 524), $bytes, 0, $length)
    return @{ profile = $(if ($mode -eq 0) { $profile } else { $null }); ssid = [Text.Encoding]::UTF8.GetString($bytes); connected = ($state -eq 1) }
  } finally { if ($data -ne [IntPtr]::Zero) { [BeanpodWlan]::WlanFreeMemory($data) } }
}
try {
  if ($payload.action -eq 'snapshot') {
    $list = [IntPtr]::Zero
    Check ([BeanpodWlan]::WlanEnumInterfaces($handle, [IntPtr]::Zero, [ref]$list))
    try {
      $count = [Runtime.InteropServices.Marshal]::ReadInt32($list, 0)
      if ($count -lt 1 -or $count -gt 64) { throw 'No usable Windows Wi-Fi interface' }
      $selected = $null
      for ($i = 0; $i -lt $count; $i++) {
        $entry = [IntPtr]::Add($list, 8 + 532 * $i)
        $id = [Runtime.InteropServices.Marshal]::PtrToStructure($entry, [type][Guid])
        $connection = Connection $id
        if ($null -eq $selected -or $connection.connected) { $selected = @{ interfaceID = $id.ToString(); profile = $connection.profile; ssid = $connection.ssid; connected = $connection.connected } }
        if ($connection.connected) { break }
      }
      if ($selected.connected -and !$selected.profile) { throw 'Current Wi-Fi uses a temporary profile and cannot be restored automatically' }
      $selected | ConvertTo-Json -Compress
    } finally { if ($list -ne [IntPtr]::Zero) { [BeanpodWlan]::WlanFreeMemory($list) } }
  } elseif ($payload.action -eq 'join' -or $payload.action -eq 'restore') {
    $id = [Guid]$payload.snapshot.interfaceID
    $parameters = New-Object BeanpodWlan+Parameters
    $parameters.bssType = 1
    if ($payload.action -eq 'join') {
      if (!$payload.ssid -or [Text.Encoding]::UTF8.GetByteCount($payload.ssid) -gt 32 -or $payload.password.Length -lt 8 -or $payload.password.Length -gt 63) { throw 'Invalid hotspot credentials' }
      $name = [Security.SecurityElement]::Escape($payload.ssid)
      $key = [Security.SecurityElement]::Escape($payload.password)
      $hex = [BitConverter]::ToString([Text.Encoding]::UTF8.GetBytes($payload.ssid)).Replace('-', '')
      $parameters.mode = 1
      $parameters.profile = '<WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1"><name>' + $name + '</name><SSIDConfig><SSID><hex>' + $hex + '</hex><name>' + $name + '</name></SSID></SSIDConfig><connectionType>ESS</connectionType><connectionMode>manual</connectionMode><MSM><security><authEncryption><authentication>WPA2PSK</authentication><encryption>AES</encryption><useOneX>false</useOneX></authEncryption><sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>' + $key + '</keyMaterial></sharedKey></security></MSM></WLANProfile>'
      Check ([BeanpodWlan]::WlanConnect($handle, [ref]$id, [ref]$parameters, [IntPtr]::Zero))
      $target = $payload.ssid
    } elseif ($payload.snapshot.connected -and $payload.snapshot.profile) {
      $parameters.mode = 0; $parameters.profile = $payload.snapshot.profile
      Check ([BeanpodWlan]::WlanConnect($handle, [ref]$id, [ref]$parameters, [IntPtr]::Zero))
      $target = $payload.snapshot.ssid
    } else {
      $code = [BeanpodWlan]::WlanDisconnect($handle, [ref]$id, [IntPtr]::Zero)
      if ($code -ne 5023) { Check $code }
      $deadline = [DateTime]::UtcNow.AddSeconds(10)
      do {
        $connection = Connection $id
        if (!$connection.connected) { @{ restored = $true; connected = $false } | ConvertTo-Json -Compress; return }
        Start-Sleep -Milliseconds 250
      } while ([DateTime]::UtcNow -lt $deadline)
      throw 'Windows Wi-Fi disconnect timed out'
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(35)
    do {
      Start-Sleep -Milliseconds 500
      $connection = Connection $id
      if ($connection.connected -and $connection.ssid -eq $target) {
        if ($payload.action -eq 'restore') { @{ connected = $true } | ConvertTo-Json -Compress; return }
        $adapter = [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object { $_.Id.Trim('{}') -eq $id.ToString() } | Select-Object -First 1
        if ($null -ne $adapter) {
          $address = $adapter.GetIPProperties().UnicastAddresses | Where-Object { $_.Address.AddressFamily -eq [Net.Sockets.AddressFamily]::InterNetwork -and $_.Address.ToString() -notlike '169.254.*' -and $_.Address.ToString() -ne '0.0.0.0' } | Select-Object -First 1
          if ($null -ne $address) { @{ connected = $true; localAddress = $address.Address.ToString(); interfaceID = $id.ToString() } | ConvertTo-Json -Compress; return }
        }
      }
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'Windows Wi-Fi connection timed out'
  } else { throw 'Invalid WLAN action' }
} finally { if ($handle -ne [IntPtr]::Zero) { [BeanpodWlan]::WlanCloseHandle($handle, [IntPtr]::Zero) | Out-Null } }
