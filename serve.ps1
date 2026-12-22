<#
    serve.ps1 -- minimal static web server for the demo.

    Serves drive-demo/ (index.html + js/) over HTTP on the loopback
    interface. Any modern browser works; no build step is required.

    Usage:
        powershell -ExecutionPolicy Bypass -File serve.ps1
        powershell -ExecutionPolicy Bypass -File serve.ps1 -Port 9000
        powershell -ExecutionPolicy Bypass -File serve.ps1 -NoOpen

    No Python, Node.js or administrator rights are required. The server only
    listens on 127.0.0.1 (loopback), so it is not reachable from the network.
#>
param(
    [int]$Port = 8123,
    [switch]$NoOpen
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not (Test-Path (Join-Path $root 'index.html'))) {
    Write-Host 'index.html not found.' -ForegroundColor Red
    Write-Host 'Run this script from the drive-demo folder.'
    exit 1
}
$rootFull = (Get-Item -LiteralPath $root).FullName

$mime = @{
    '.html' = 'text/html; charset=utf-8'
    '.js'   = 'text/javascript; charset=utf-8'
    '.mjs'  = 'text/javascript; charset=utf-8'
    '.wasm' = 'application/wasm'
    '.css'  = 'text/css; charset=utf-8'
    '.json' = 'application/json; charset=utf-8'
    '.png'  = 'image/png'
    '.jpg'  = 'image/jpeg'
    '.jpeg' = 'image/jpeg'
    '.webp' = 'image/webp'
    '.svg'  = 'image/svg+xml'
    '.ico'  = 'image/x-icon'
    '.txt'  = 'text/plain; charset=utf-8'
}

$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $Port)
try {
    $listener.Start()
} catch {
    Write-Host "Could not listen on port $Port (it may already be in use)." -ForegroundColor Red
    Write-Host $_.Exception.Message
    exit 1
}

$url = "http://localhost:$Port/index.html"
Write-Host ''
Write-Host '  PROCEDURAL DRIVE  --  local preview server' -ForegroundColor Cyan
Write-Host "  root : $rootFull"
Write-Host "  url  : $url" -ForegroundColor Green
Write-Host '  stop : Ctrl+C'
Write-Host ''

if (-not $NoOpen) {
    try { Start-Process $url } catch { Write-Host '(open the URL above manually)' }
}

function Send-Bytes {
    param($Stream, [string]$Head, [byte[]]$Body)
    $headBytes = [System.Text.Encoding]::ASCII.GetBytes($Head)
    $Stream.Write($headBytes, 0, $headBytes.Length)
    if ($Body -and $Body.Length -gt 0) { $Stream.Write($Body, 0, $Body.Length) }
    $Stream.Flush()
}

try {
    while ($true) {
        $client = $listener.AcceptTcpClient()
        try {
            $client.ReceiveTimeout = 5000
            $client.SendTimeout = 15000
            $stream = $client.GetStream()

            # ---- request line + headers (ASCII) ----
            $reader = [System.IO.StreamReader]::new(
                $stream, [System.Text.Encoding]::ASCII, $false, 2048, $true)
            $requestLine = $reader.ReadLine()
            if ([string]::IsNullOrWhiteSpace($requestLine)) { continue }
            while ($true) {
                $line = $reader.ReadLine()
                if ($null -eq $line -or $line -eq '') { break }
            }

            $parts = $requestLine.Split(' ')
            $method = $parts[0]
            $target = if ($parts.Length -gt 1) { $parts[1] } else { '/' }
            $target = $target.Split('?')[0].Split('#')[0]
            if ($target -eq '/' -or $target -eq '') { $target = '/index.html' }

            $rel = [System.Uri]::UnescapeDataString($target).TrimStart('/').Replace('/', '\')
            $full = [System.IO.Path]::GetFullPath((Join-Path $rootFull $rel))

            if (-not $full.StartsWith($rootFull, [System.StringComparison]::OrdinalIgnoreCase)) {
                Send-Bytes $stream "HTTP/1.1 403 Forbidden`r`nContent-Length: 0`r`nConnection: close`r`n`r`n" $null
                continue
            }

            if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
                $msg = [System.Text.Encoding]::UTF8.GetBytes("404 Not Found: $target")
                Send-Bytes $stream ("HTTP/1.1 404 Not Found`r`nContent-Type: text/plain; charset=utf-8`r`nContent-Length: " + $msg.Length + "`r`nConnection: close`r`n`r`n") $msg
                continue
            }

            $ext = [System.IO.Path]::GetExtension($full).ToLowerInvariant()
            $type = if ($mime.ContainsKey($ext)) { $mime[$ext] } else { 'application/octet-stream' }
            $body = [System.IO.File]::ReadAllBytes($full)

            if ($method -eq 'HEAD') {
                Send-Bytes $stream ("HTTP/1.1 200 OK`r`nContent-Type: $type`r`nContent-Length: " + $body.Length + "`r`nCache-Control: no-store`r`nConnection: close`r`n`r`n") $null
            } elseif ($method -eq 'GET') {
                Send-Bytes $stream ("HTTP/1.1 200 OK`r`nContent-Type: $type`r`nContent-Length: " + $body.Length + "`r`nCache-Control: no-store`r`nConnection: close`r`n`r`n") $body
            } else {
                Send-Bytes $stream "HTTP/1.1 405 Method Not Allowed`r`nContent-Length: 0`r`nConnection: close`r`n`r`n" $null
            }
        } catch {
            # A single broken request must never take the server down.
        } finally {
            if ($client) { $client.Close() }
        }
    }
} finally {
    $listener.Stop()
    Write-Host ''
    Write-Host 'server stopped.'
}

