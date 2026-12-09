<#
  Oriole Exam Browser - key guard.

  Windows handles Alt+Tab and the Windows key before any program sees them, so the exam window can't stop them itself. This small
  helper is started by the Oriole Exam Browser during an exam. It swallows exactly these keys, and ONLY while the Oriole window is the
  window in front:

      the Windows key (so Win+Tab, Win+D, the Start menu ...), Alt+Tab, Alt+Esc, Alt+F4, Ctrl+Esc

  Everything else - typing, shortcuts, Task Manager (Ctrl+Shift+Esc) - passes through untouched.
  It does NOT record, log, store or send any key. It stops by itself the moment the Oriole Exam Browser closes.

  Parameters:  -AppPid     the process id of the Oriole Exam Browser's window
               -ParentPid  the process id to watch; the guard quits when it is gone
#>
param(
  [Parameter(Mandatory = $true)][int]$AppPid,
  [Parameter(Mandatory = $true)][int]$ParentPid
)
$ErrorActionPreference = "Stop"

Add-Type -TypeDefinition @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

public static class OrioleKeyGuard
{
    private const int WH_KEYBOARD_LL = 13;
    private const int VK_TAB = 0x09, VK_ESCAPE = 0x1B, VK_F4 = 0x73, VK_LWIN = 0x5B, VK_RWIN = 0x5C, VK_SHIFT = 0x10, VK_CONTROL = 0x11;
    private const uint LLKHF_ALTDOWN = 0x20;

    [StructLayout(LayoutKind.Sequential)]
    private struct KBDLLHOOKSTRUCT { public uint vkCode; public uint scanCode; public uint flags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)]
    private struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int ptX; public int ptY; }

    private delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);
    [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(IntPtr hhk);
    [DllImport("user32.dll")] private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int vKey);
    [DllImport("user32.dll")] private static extern int GetMessage(out MSG msg, IntPtr hWnd, uint min, uint max);
    [DllImport("kernel32.dll")] private static extern IntPtr GetModuleHandle(string name);

    private static HookProc proc = Callback;   // kept in a field so it is not garbage-collected while the hook is installed
    private static IntPtr hook = IntPtr.Zero;
    private static uint appPid;

    // The one rule: which keys are swallowed. (Mirrored by swallowSystemKey() in oriole-browser/src/policy.ts, which is tested.)
    private static bool Swallow(int vk, bool alt, bool ctrl, bool shift)
    {
        if (vk == VK_LWIN || vk == VK_RWIN) return true;
        if (alt && (vk == VK_TAB || vk == VK_ESCAPE || vk == VK_F4)) return true;
        if (ctrl && !shift && !alt && vk == VK_ESCAPE) return true;   // Ctrl+Esc opens Start; Ctrl+Shift+Esc (Task Manager) is left alone
        return false;
    }

    private static bool OurWindowIsInFront()
    {
        uint pid;
        GetWindowThreadProcessId(GetForegroundWindow(), out pid);
        return pid == appPid;
    }

    private static IntPtr Callback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0 && OurWindowIsInFront())
        {
            KBDLLHOOKSTRUCT k = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
            bool alt = (k.flags & LLKHF_ALTDOWN) != 0;
            bool ctrl = (GetAsyncKeyState(VK_CONTROL) & 0x8000) != 0;
            bool shift = (GetAsyncKeyState(VK_SHIFT) & 0x8000) != 0;
            if (Swallow((int)k.vkCode, alt, ctrl, shift)) return (IntPtr)1;
        }
        return CallNextHookEx(hook, nCode, wParam, lParam);
    }

    /// Installs the hook, waits for it to be in place, and keeps it until the parent process is gone. Returns an exit code.
    public static int Run(int appProcessId, int parentProcessId)
    {
        appPid = (uint)appProcessId;
        hook = SetWindowsHookEx(WH_KEYBOARD_LL, proc, GetModuleHandle(null), 0);
        if (hook == IntPtr.Zero) { Console.Error.WriteLine("KEYGUARD_FAILED: could not install the keyboard hook (error " + Marshal.GetLastWin32Error() + ")"); return 3; }

        Thread watchdog = new Thread(delegate ()
        {
            try { Process.GetProcessById(parentProcessId).WaitForExit(); } catch (Exception) { /* the parent is already gone */ }
            UnhookWindowsHookEx(hook);
            Environment.Exit(0);
        });
        watchdog.IsBackground = true;
        watchdog.Start();

        Console.WriteLine("KEYGUARD_READY");
        Console.Out.Flush();
        MSG msg;
        while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) { }   // a keyboard hook only works while its thread pumps messages
        UnhookWindowsHookEx(hook);
        return 0;
    }
}
"@

exit ([OrioleKeyGuard]::Run($AppPid, $ParentPid))
