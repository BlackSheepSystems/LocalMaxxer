param([Parameter(Mandatory)][string]$Exe, [Parameter(Mandatory)][string]$Version, [string]$Name = 'LocalMaxxer')
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
public static class ExeInfo {
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr BeginUpdateResource(string file, bool deleteExisting);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateResource(IntPtr update, IntPtr type, IntPtr name, ushort lang, byte[] data, uint size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool EndUpdateResource(IntPtr update, bool discard);

  static void Pad(MemoryStream m) { while (m.Length % 4 != 0) m.WriteByte(0); }

  static byte[] Block(string key, byte[] value, ushort valueLength, ushort type, List<byte[]> children) {
    var m = new MemoryStream();
    var w = new BinaryWriter(m);
    w.Write((ushort)0); w.Write(valueLength); w.Write(type);
    w.Write(Encoding.Unicode.GetBytes(key + "\0"));
    Pad(m);
    if (value != null) { w.Write(value); Pad(m); }
    if (children != null) foreach (var c in children) { w.Write(c); Pad(m); }
    var b = m.ToArray();
    int len = b.Length;
    if (children == null && value != null && type == 1) len = b.Length;
    b[0] = (byte)(len & 0xFF); b[1] = (byte)(len >> 8);
    return b;
  }

  static byte[] Str(string key, string val) {
    var v = Encoding.Unicode.GetBytes(val + "\0");
    return Block(key, v, (ushort)(val.Length + 1), 1, null);
  }

  public static void Apply(string exe, string name, string version) {
    var parts = new List<ushort>();
    foreach (var p in version.Split('.')) parts.Add(ushort.Parse(p));
    while (parts.Count < 4) parts.Add(0);
    uint ms = ((uint)parts[0] << 16) | parts[1];
    uint ls = ((uint)parts[2] << 16) | parts[3];
    var fixedInfo = new MemoryStream();
    var fw = new BinaryWriter(fixedInfo);
    foreach (uint v in new uint[] { 0xFEEF04BD, 0x00010000, ms, ls, ms, ls, 0x3F, 0, 0x40004, 1, 0, 0, 0 }) fw.Write(v);
    var strings = new List<byte[]> {
      Str("CompanyName", name),
      Str("FileDescription", name),
      Str("FileVersion", version),
      Str("InternalName", name),
      Str("LegalCopyright", "Copyright (c) 2026 " + name),
      Str("OriginalFilename", name + ".exe"),
      Str("ProductName", name),
      Str("ProductVersion", version)
    };
    var table = Block("040904B0", null, 0, 1, strings);
    var sfi = Block("StringFileInfo", null, 0, 1, new List<byte[]> { table });
    var trans = Block("Translation", BitConverter.GetBytes((uint)0x04B00409), 4, 0, null);
    var vfi = Block("VarFileInfo", null, 0, 1, new List<byte[]> { trans });
    var root = Block("VS_VERSION_INFO", fixedInfo.ToArray(), 52, 0, new List<byte[]> { sfi, vfi });
    IntPtr upd = BeginUpdateResource(exe, false);
    if (upd == IntPtr.Zero) throw new Exception("could not edit " + exe + " (" + Marshal.GetLastWin32Error() + ")");
    if (!UpdateResource(upd, (IntPtr)16, (IntPtr)1, 1033, root, (uint)root.Length)) throw new Exception("could not write version info (" + Marshal.GetLastWin32Error() + ")");
    if (!EndUpdateResource(upd, false)) throw new Exception("could not save " + exe + " (" + Marshal.GetLastWin32Error() + ")");
  }
}
"@
[ExeInfo]::Apply((Resolve-Path $Exe).Path, $Name, $Version)
