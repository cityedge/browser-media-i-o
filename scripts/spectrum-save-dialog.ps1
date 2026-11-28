param([int]$BrowserProcess, [string]$OutputName, [switch]$Cancel)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class TestDialog {
    delegate bool Visitor(IntPtr handle, IntPtr arg);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visitor callback, IntPtr arg);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Visitor callback, IntPtr arg);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageW")] static extern IntPtr ReadMessage(IntPtr h, uint m, IntPtr w, StringBuilder text);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageW")] static extern IntPtr SetMessage(IntPtr h, uint m, IntPtr w, string text);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint id);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder name, int size);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint command);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint message, IntPtr wp, IntPtr lp);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
    public static bool SetFileName(IntPtr dialog, string filename) {
        bool found = false;
        EnumChildWindows(dialog,(h,arg) => {
            var name = new StringBuilder(256); GetClassName(h,name,256);
            if (name.ToString() != "Edit") return true;
            var value = new StringBuilder(1024);
            ReadMessage(h,0x000D,(IntPtr)value.Capacity,value);
            if (!String.Equals(value.ToString(),"front.mp4",StringComparison.OrdinalIgnoreCase)
               && !String.Equals(value.ToString(),"front",StringComparison.OrdinalIgnoreCase)) return true;
            SetMessage(h,0x000C,IntPtr.Zero,filename);
            value.Clear(); ReadMessage(h,0x000D,(IntPtr)value.Capacity,value);
            found = value.ToString() == filename;
            return !found;
        },IntPtr.Zero);
        return found;
    }
    public static IntPtr Find(uint[] pids) {
        IntPtr result = IntPtr.Zero;
        EnumWindows((h,arg) => {
            var name = new StringBuilder(256); GetClassName(h,name,256);
            if (name.ToString() != "#32770") return true;
            for (IntPtr w = h; w != IntPtr.Zero; w = GetWindow(w,4)) {
                uint id; GetWindowThreadProcessId(w, out id);
                if (Array.IndexOf(pids,id)>=0) {result=h; return false;}
            }
            return true;
        },IntPtr.Zero);
        return result;
    }
}
'@
$deadline = [DateTime]::UtcNow.AddSeconds(25)
do {
    if (!$ids -or [DateTime]::UtcNow -gt $nextRefresh) {
        $processes = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId
        $ids = @([uint32]$BrowserProcess)
        $frontier = $ids
        while ($frontier) {
            $frontier = @($processes | Where-Object { $frontier -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId } | ForEach-Object ProcessId)
            $ids += $frontier
        }
        $nextRefresh = [DateTime]::UtcNow.AddSeconds(3)
    }
    $hwnd = [TestDialog]::Find($ids)
    if ($hwnd -ne [IntPtr]::Zero) {
        if ($Cancel -or [TestDialog]::SetFileName($hwnd,$OutputName)) { break }
    }
    Start-Sleep -Milliseconds 100
} while ([DateTime]::UtcNow -lt $deadline)
if ([DateTime]::UtcNow -ge $deadline) { throw 'Cannot locate the native Save dialog and suggested filename for the test browser.' }
$command = if ($Cancel) { 2 } else { 1 }
if (![TestDialog]::PostMessage($hwnd, 0x0111, $command, [IntPtr]::Zero)) { throw 'Native dialog command failed.' }
$deadline = [DateTime]::UtcNow.AddSeconds(8)
while ([TestDialog]::IsWindow($hwnd) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
if ([TestDialog]::IsWindow($hwnd)) { throw 'Native Save dialog is still open.' }
Write-Output ('Closed ' + $command)
