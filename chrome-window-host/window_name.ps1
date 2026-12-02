$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class ChromeWindowNative {
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder className, int maxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
}
'@

$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
$handle = [IntPtr][long]$request.handle
if (-not [ChromeWindowNative]::IsWindow($handle)) { throw 'The Chrome window no longer exists.' }
$processIdValue = [uint32]0
[void][ChromeWindowNative]::GetWindowThreadProcessId($handle, [ref]$processIdValue)
$className = [System.Text.StringBuilder]::new(256)
[void][ChromeWindowNative]::GetClassName($handle, $className, $className.Capacity)
if ((Get-Process -Id $processIdValue).ProcessName -ne 'chrome' -or $className.ToString() -ne 'Chrome_WidgetWin_1') {
    throw 'The native messaging parent is not a Chrome browser window.'
}
$root = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
$scope = [System.Windows.Automation.TreeScope]::Descendants

function Find-Element([System.Windows.Automation.AutomationElement]$parent, [string]$property, [string]$value) {
    $automationProperty = if ($property -eq 'id') {
        [System.Windows.Automation.AutomationElement]::AutomationIdProperty
    } else {
        [System.Windows.Automation.AutomationElement]::NameProperty
    }
    $condition = [System.Windows.Automation.PropertyCondition]::new($automationProperty, $value)
    for ($i = 0; $i -lt 30; $i++) {
        $element = $parent.FindFirst($scope, $condition)
        if ($null -ne $element) { return $element }
        Start-Sleep -Milliseconds 100
    }
    throw "Chrome UI element '$value' was not found. Use an English-language Chrome window and close any open dialogs."
}

function Wait-DialogClosed {
    for ($i = 0; $i -lt 30; $i++) {
        if ($null -eq $root.FindFirst($scope, $dialogCondition)) { return }
        Start-Sleep -Milliseconds 100
    }
    throw 'The Chrome window-name dialog did not close.'
}

$dialogCondition = [System.Windows.Automation.AndCondition]::new(
    [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, 'Name this window'),
    [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Window))
$existing = $root.FindFirst($scope, $dialogCondition)
if ($null -ne $existing) { throw 'Close the existing Chrome window-name dialog before continuing.' }

$dialogOpen = $false
$menuOpen = $false
try {
    $menu = Find-Element $root 'id' 'view_1007'
    $menu.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
    $menuOpen = $true
    Start-Sleep -Milliseconds 200
    (Find-Element $root 'name' 'More tools').GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
    Start-Sleep -Milliseconds 200
    (Find-Element $root 'name' ("Name window" + [char]0x2026)).GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    $menuOpen = $false
    $dialogOpen = $true
    Start-Sleep -Milliseconds 600
    $dialog = $root.FindFirst($scope, $dialogCondition)
    if ($null -eq $dialog) { throw 'Chrome did not open the window-name dialog.' }
    $field = Find-Element $dialog 'name' 'Window name'
    $valuePattern = $field.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    if ($request.action -eq 'get') {
        $name = $valuePattern.Current.Value
        (Find-Element $dialog 'name' 'Cancel').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    } elseif ($request.action -eq 'set') {
        $valuePattern.SetValue([string]$request.name)
        Start-Sleep -Milliseconds 1000
        (Find-Element $dialog 'name' 'OK').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        $name = [string]$request.name
    } else {
        throw 'Unknown window-name action.'
    }
    Wait-DialogClosed
    $dialogOpen = $false
    if ($request.action -eq 'set' -and $name) {
        $title = [System.Text.StringBuilder]::new($name.Length + 1024)
        [void][ChromeWindowNative]::GetWindowText($handle, $title, $title.Capacity)
        if ($title.ToString() -ne $name) { throw 'Chrome did not apply the requested window name.' }
    }
    @{ name = $name } | ConvertTo-Json -Compress
} finally {
    if ($dialogOpen) {
        if ($null -ne $dialog) {
            (Find-Element $dialog 'name' 'Cancel').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
            Wait-DialogClosed
        }
    } elseif ($menuOpen) {
        $menu.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Collapse()
    }
}
