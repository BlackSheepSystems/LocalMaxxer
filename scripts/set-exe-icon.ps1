param([Parameter(Mandatory)][string]$Exe, [Parameter(Mandatory)][string]$Icon)
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
public static class ExeIcon {
  const uint LOAD_LIBRARY_AS_DATAFILE = 0x2;
  static readonly IntPtr RT_ICON = (IntPtr)3;
  static readonly IntPtr RT_GROUP_ICON = (IntPtr)14;
  delegate bool NameProc(IntPtr module, IntPtr type, IntPtr name, IntPtr param);
  delegate bool LangProc(IntPtr module, IntPtr type, IntPtr name, ushort lang, IntPtr param);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr LoadLibraryEx(string file, IntPtr reserved, uint flags);
  [DllImport("kernel32.dll")] static extern bool FreeLibrary(IntPtr module);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool EnumResourceNames(IntPtr module, IntPtr type, NameProc proc, IntPtr param);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool EnumResourceLanguages(IntPtr module, IntPtr type, IntPtr name, LangProc proc, IntPtr param);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindResourceEx(IntPtr module, IntPtr type, IntPtr name, ushort lang);
  [DllImport("kernel32.dll")] static extern IntPtr LoadResource(IntPtr module, IntPtr info);
  [DllImport("kernel32.dll")] static extern IntPtr LockResource(IntPtr data);
  [DllImport("kernel32.dll")] static extern uint SizeofResource(IntPtr module, IntPtr info);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr BeginUpdateResource(string file, bool deleteExisting);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool UpdateResource(IntPtr update, IntPtr type, IntPtr name, ushort lang, byte[] data, uint size);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool UpdateResource(IntPtr update, IntPtr type, string name, ushort lang, byte[] data, uint size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool EndUpdateResource(IntPtr update, bool discard);

  public static string Apply(string exe, string ico) {
    byte[] icon = File.ReadAllBytes(ico);
    int count = BitConverter.ToUInt16(icon, 4);
    IntPtr mod = LoadLibraryEx(exe, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE);
    if (mod == IntPtr.Zero) throw new Exception("could not open " + exe);
    object groupName = null;
    ushort lang = 0;
    var oldIds = new List<ushort>();
    EnumResourceNames(mod, RT_GROUP_ICON, (m, t, n, p) => {
      groupName = ((ulong)n >> 16) == 0 ? (object)(ushort)(ulong)n : Marshal.PtrToStringUni(n);
      EnumResourceLanguages(m, t, n, (m2, t2, n2, l, p2) => { lang = l; return false; }, IntPtr.Zero);
      IntPtr info = FindResourceEx(m, t, n, lang);
      int size = (int)SizeofResource(m, info);
      byte[] data = new byte[size];
      Marshal.Copy(LockResource(LoadResource(m, info)), data, 0, size);
      int c = BitConverter.ToUInt16(data, 4);
      for (int i = 0; i < c; i++) oldIds.Add(BitConverter.ToUInt16(data, 6 + i * 14 + 12));
      return false;
    }, IntPtr.Zero);
    FreeLibrary(mod);
    if (groupName == null) { groupName = (ushort)1; lang = 1033; }
    var ids = new List<ushort>(oldIds);
    ushort next = 1;
    foreach (var id in ids) if (id >= next) next = (ushort)(id + 1);
    while (ids.Count < count) ids.Add(next++);
    IntPtr upd = BeginUpdateResource(exe, false);
    if (upd == IntPtr.Zero) throw new Exception("could not edit " + exe + " (" + Marshal.GetLastWin32Error() + ")");
    foreach (var id in oldIds) UpdateResource(upd, RT_ICON, (IntPtr)id, lang, null, 0);
    var group = new MemoryStream();
    var w = new BinaryWriter(group);
    w.Write((ushort)0); w.Write((ushort)1); w.Write((ushort)count);
    for (int i = 0; i < count; i++) {
      int e = 6 + i * 16;
      int bytes = BitConverter.ToInt32(icon, e + 8);
      int offset = BitConverter.ToInt32(icon, e + 12);
      byte[] img = new byte[bytes];
      Array.Copy(icon, offset, img, 0, bytes);
      if (!UpdateResource(upd, RT_ICON, (IntPtr)ids[i], lang, img, (uint)bytes)) throw new Exception("icon image " + i + " failed");
      w.Write(icon, e, 12);
      w.Write(ids[i]);
    }
    byte[] g = group.ToArray();
    bool ok = groupName is string ? UpdateResource(upd, RT_GROUP_ICON, (string)groupName, lang, g, (uint)g.Length) : UpdateResource(upd, RT_GROUP_ICON, (IntPtr)(ushort)groupName, lang, g, (uint)g.Length);
    if (!ok) throw new Exception("icon group failed");
    if (!EndUpdateResource(upd, false)) throw new Exception("saving " + exe + " failed (" + Marshal.GetLastWin32Error() + ")");
    return string.Format("group {0}, language {1}, replaced {2} images with {3}", groupName, lang, oldIds.Count, count);
  }
}
"@
Write-Host ([ExeIcon]::Apply((Resolve-Path $Exe).Path, (Resolve-Path $Icon).Path))
