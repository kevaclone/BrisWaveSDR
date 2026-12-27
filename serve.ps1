# Serves BrisWave SDR to this computer only (localhost) and opens it in Edge or Chrome.
$ErrorActionPreference = 'Stop'
$page = Join-Path $PSScriptRoot 'BrisWave SDR.html'
$url = 'http://localhost:8073/'

function Show-Message($text) {
    Write-Host $text
    Add-Type -AssemblyName System.Windows.Forms
    [void][System.Windows.Forms.MessageBox]::Show($text, 'BrisWave SDR')
}
function Open-App {
    foreach ($exe in 'msedge', 'chrome') {
        try { Start-Process $exe "--app=$url"; return } catch { }
    }
    Show-Message "Open $url in Microsoft Edge or Google Chrome."
}

# If an earlier copy is still running, ask it to stop so that this version is the one served.
$listener = $null
foreach ($attempt in 1..6) {
    $try = New-Object System.Net.HttpListener
    $try.Prefixes.Add($url)
    try { $try.Start(); $listener = $try; break }
    catch {
        try { Invoke-WebRequest -UseBasicParsing -Method Post -Uri ($url + 'quit') -Headers @{ 'X-BrisWave' = '1' } -TimeoutSec 2 | Out-Null } catch { }
        Start-Sleep -Milliseconds 500
    }
}
if (-not $listener) {
    Show-Message 'Something is already using port 8073, probably an older BrisWave. Close its black window (or restart the PC), then start again.'
    exit 1
}

try { Open-App } catch { Show-Message $_.Exception.Message }
Write-Host "BrisWave SDR is running at $url"

# The app checks in every 20 seconds. With no check-in for 15 minutes it has been closed.
$idle = [Diagnostics.Stopwatch]::StartNew()
$task = $listener.GetContextAsync()
while ($listener.IsListening) {
    if (-not $task.Wait(2000)) {
        if ($idle.Elapsed.TotalMinutes -ge 15) { break }
        continue
    }
    $ctx = $task.Result
    $idle.Restart()
    $quit = $false
    try {
        $req = $ctx.Request; $res = $ctx.Response
        $body = $null
        if ($req.Url.AbsolutePath -eq '/launch-dab' -and $req.HttpMethod -eq 'POST' -and $req.Headers['X-BrisWave'] -eq '1') {
            $app = Get-ChildItem -Path $env:ProgramFiles, ${env:ProgramFiles(x86)}, "$env:LOCALAPPDATA\Programs", "$env:USERPROFILE\Downloads", "$env:USERPROFILE\Desktop", $PSScriptRoot `
                   -Filter 'AbracaDABra.exe' -Recurse -Depth 3 -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($app) { Start-Process $app.FullName -WorkingDirectory $app.DirectoryName; $msg = 'Dongle released. AbracaDABra is starting.' }
            else { $msg = 'Dongle released. AbracaDABra.exe was not found in Program Files, Downloads or Desktop; open it yourself.' }
            $body = [Text.Encoding]::UTF8.GetBytes($msg)
            $res.ContentType = 'text/plain; charset=utf-8'
        }
        elseif ($req.HttpMethod -eq 'POST' -and $req.Headers['X-BrisWave'] -eq '1' -and $req.Url.AbsolutePath -in '/ping', '/quit') {
            $res.StatusCode = 204
            $quit = $req.Url.AbsolutePath -eq '/quit'
        }
        elseif ($req.Url.AbsolutePath -eq '/') {
            $body = [IO.File]::ReadAllBytes($page)
            $res.ContentType = 'text/html; charset=utf-8'
            $res.Headers['Cache-Control'] = 'no-store'
        }
        else { $res.StatusCode = 404 }
        if ($body) { $res.ContentLength64 = $body.Length; $res.OutputStream.Write($body, 0, $body.Length) }
        $res.Close()
    } catch { Write-Host $_.Exception.Message }
    if ($quit) { break }
    $task = $listener.GetContextAsync()
}
$listener.Stop()
