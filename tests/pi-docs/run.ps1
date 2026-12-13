param([Parameter(Mandatory)][string]$PluginDirectory)
$ErrorActionPreference = 'Stop'
$plugin = (Resolve-Path $PluginDirectory).Path
$repo = (Resolve-Path "$PSScriptRoot/../..").Path
$work = New-Item -ItemType Directory -Path (Join-Path (Get-Location) ('document-test-' + [guid]::NewGuid()))
Write-Host "Test workspace $($work.FullName)"
Push-Location $work.FullName
try {
    New-Item -ItemType Directory .pi/agents | Out-Null
    foreach ($role in 'doc-reader','doc-checker') {
        Set-Content ".pi/agents/$role.md" "---`nname: $role`ndescription: Document test $role`ntools: read`n---`nYou are a document clerk. Prefix every answer with $role followed by one space. Use no tools."
    }
    Set-Content A.md "# Plum`nCount: 12"
    Set-Content B.md "# Lime`nCount: 7"
    Set-Content C.md "# Pear`nCount: 9"
    Copy-Item "$PSScriptRoot/check.ts" ./check.ts
    Copy-Item "$PSScriptRoot/discovery.ts" ./discovery.ts
    New-Item -ItemType Directory -Path empty | Out-Null
    New-Item -ItemType Directory -Path definitions/.pi | Out-Null
    Copy-Item "$repo/.pi/agents" ./definitions/.pi/agents -Recurse
    New-Item -ItemType Directory -Path ./node_modules/@ladbabynpm | Out-Null
    New-Item -ItemType Junction -Path ./node_modules/@ladbabynpm/picc-subagents -Target $plugin | Out-Null
    $argsPi = @('--no-session','-e',"$plugin/src/index.ts")
    pi @argsPi -e ./discovery.ts -p /doc-discovery
    if ($LASTEXITCODE -or !(Test-Path discovery.json)) { throw 'Role discovery failed' }
    pi @argsPi -e ./check.ts -p /doc-check
    if ($LASTEXITCODE -or !(Test-Path report.json)) { throw 'Pi document command failed' }
    node -e "const r=require('./report.json');if(!r.passed)throw Error(r.failure)"
    if ($LASTEXITCODE) { throw 'Document assertions failed' }
    $events = pi @argsPi --mode json -p 'Use the Agent tool exactly once, foreground, subagent_type doc-checker. Ask it to compare # Pear Count 9 with extracted Pear=8 and reply with its role prefix plus FAIL if inconsistent. Relay the reply exactly. No other tools.'
    if ($LASTEXITCODE) { throw 'Pi negative case failed' }
    $parsed = $events | ForEach-Object { $_ | ConvertFrom-Json }
    $calls = @($parsed | Where-Object type -eq tool_execution_start)
    $results = @($parsed | Where-Object type -eq tool_execution_end)
    $final = $parsed | Where-Object { $_.type -eq 'message_end' -and $_.message.role -eq 'assistant' } | Select-Object -Last 1
    if ($calls.Count -ne 1 -or $calls[0].toolName -ne 'Agent' -or $calls[0].args.subagent_type -ne 'doc-checker' -or
        $results.Count -ne 1 -or $results[0].isError -or ($results[0].result.content.text -join '') -notmatch 'doc-checker FAIL' -or
        ($final.message.content.text -join '').Trim() -ne 'doc-checker FAIL') { throw 'Incorrect negative case or relay' }
    Set-Content negative.txt 'doc-checker FAIL'
    Write-Host 'Document integration checks passed'
} finally { Pop-Location }
