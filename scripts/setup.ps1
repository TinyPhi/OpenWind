# setup.ps1 -- Full OpenWind setup orchestrator (called by setup.bat)
# Creates ../zitadel/ at runtime, pulls the official Zitadel image, generates a
# PAT, then runs the OpenWind bootstrap -- all in one shot.
#
# To use a Zitadel that already runs elsewhere (for example Zitadel Cloud), set these in the
# environment or in .env.local (the environment wins). No Zitadel container is started then:
#   ZITADEL_DEPLOYMENT=external
#   ZITADEL_URL=https://<your instance>
#   ZITADEL_SETUP_PAT=<service user token>   first run only
#   BOOTSTRAP_DEMO_USERS=true                optional; external creates no demo users by default

param()
$ErrorActionPreference = 'Stop'

# Paths
$owDir     = Split-Path $PSScriptRoot -Parent
$zitaDir   = Join-Path (Split-Path $owDir -Parent) 'zitadel'
$outputDir = Join-Path $zitaDir 'output'
$patFile   = Join-Path $outputDir 'pat.txt'
$genPatSrc = Join-Path $owDir 'scripts\gen-pat.mjs'
$template  = Join-Path $owDir 'scripts\zitadel-compose-template.yml'
$envLocal  = Join-Path $owDir '.env.local'

# ── Compose project isolation ────────────────────────────────────────────────
# Docker volumes/networks are named "{project}_{resource}" -- a GLOBAL engine
# namespace, not scoped to this checkout's path. Without a unique project name,
# a second checkout of this repo anywhere on the same machine (a test clone, a
# coworker's fork, a throwaway eval) silently shares -- and can destroy -- the
# real dev environment's Postgres/Zitadel data. Derive one from this checkout's
# absolute path so isolation is automatic, not something anyone has to remember.
$md5 = [System.Security.Cryptography.MD5]::Create()
$hashBytes = $md5.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($owDir))
$pathHash = ([System.BitConverter]::ToString($hashBytes) -replace '-', '').Substring(0, 8).ToLower()
$owProjectName = if ($env:COMPOSE_PROJECT_NAME) { $env:COMPOSE_PROJECT_NAME } else { "openwind-$pathHash" }
$zitaProjectName = "zitadel-$pathHash"

function Banner($msg) { Write-Host "" ; Write-Host "  $msg" -ForegroundColor Cyan }
function Ok($msg)     { Write-Host "  [+] $msg" -ForegroundColor Green }
function Info($msg)   { Write-Host "  --> $msg" -ForegroundColor DarkGray }
function Fail($msg)   { Write-Host "" ; Write-Host "  [!] $msg" -ForegroundColor Red ; Write-Host "" ; exit 1 }

function New-RandomToken($length) {
    $chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
    -join (1..$length | ForEach-Object { $chars[(Get-Random -Maximum $chars.Length)] })
}

# The first line with a value: an empty one must not hide a key saved below it.
function Get-EnvLocalValue($key) {
    if (-not (Test-Path $envLocal)) { return $null }
    $line = Select-String -Path $envLocal -Pattern "^$key=." -SimpleMatch:$false | Select-Object -First 1
    if (-not $line) { return $null }
    return ($line.Line -split '=', 2)[1]
}

function Initialize-EnvLocal {
    if (Test-Path $envLocal -PathType Leaf) { return }
    $example = Join-Path $owDir '.env.example'
    if (Test-Path $example) {
        Copy-Item $example $envLocal
        Ok "Created .env.local from .env.example"
    } else {
        New-Item -ItemType File $envLocal | Out-Null
    }
}

# A setting from .env.local: last line wins, surrounding spaces and quotes removed.
function Get-EnvLocalSetting($key) {
    if (-not (Test-Path $envLocal)) { return '' }
    $line = Select-String -Path $envLocal -Pattern "^$key=" -CaseSensitive | Select-Object -Last 1
    if (-not $line) { return '' }
    return ConvertTo-Setting (($line.Line -split '=', 2)[1])
}

function ConvertTo-Setting($raw) {
    $value = "$raw".Trim()
    if ($value -match '^"(.*)"$' -or $value -match "^'(.*)'$") { $value = $Matches[1] }
    return $value
}

# A setting from the environment, else from .env.local; empty counts as unset.
function Get-Setting($key) {
    $value = ConvertTo-Setting ([Environment]::GetEnvironmentVariable($key))
    if ($value) { return $value }
    return Get-EnvLocalSetting $key
}

# -- The Zitadel address for Compose --
# Compose fills ${ZITADEL_URL} in docker-compose.yml from the shell or .env, never from .env.local.
# Without this, a later `docker compose up` would point the backend at the local Zitadel.
$composeEnv = Join-Path $owDir '.env'
$savedLine  = '# before external setup: '

function Edit-ComposeEnv($change) {
    $text = if (Test-Path $composeEnv) { [IO.File]::ReadAllText($composeEnv) } else { '' }
    $newline = if ($text.Contains("`r`n")) { "`r`n" } else { "`n" }
    $lines = @(($text -replace "`r?`n$", '') -split "`r?`n")
    if (-not $text) { $lines = @() }
    $result = @(& $change $lines)
    # Without a byte order mark: Compose would read it as part of the first name.
    [IO.File]::WriteAllText($composeEnv, ($result -join $newline) + $newline, (New-Object Text.UTF8Encoding($false)))
}

function Save-ComposeUrl($url) {
    Edit-ComposeEnv {
        param($lines)
        $keep = @($lines | Where-Object { $_.StartsWith("${savedLine}ZITADEL_URL=") }).Count -gt 0
        $found = $false
        $done = $false
        foreach ($line in $lines) {
            if ($line -cnotmatch '^ZITADEL_URL=') { $line; continue }
            if (-not $keep) { "$savedLine$line"; $found = $true }
            if (-not $done) { "ZITADEL_URL=$url"; $done = $true }
        }
        if (-not $keep -and -not $found) { "${savedLine}ZITADEL_URL=" }
        if (-not $done) { "ZITADEL_URL=$url" }
    }
}

function Restore-ComposeUrl {
    if (-not (Test-Path $composeEnv)) { return }
    $saved = "${savedLine}ZITADEL_URL="
    if (-not (Select-String -Path $composeEnv -Pattern $saved -SimpleMatch -Quiet)) { return }
    $external = "$(Select-String -Path $composeEnv -Pattern '^ZITADEL_URL=(.*)$' -CaseSensitive |
        Select-Object -First 1 | ForEach-Object { $_.Matches[0].Groups[1].Value.Trim() })"
    Edit-ComposeEnv {
        param($lines)
        foreach ($line in $lines) {
            if ($line -cmatch '^ZITADEL_URL=') { continue }
            if ($line.StartsWith($saved)) { $line.Substring($savedLine.Length) } else { $line }
        }
    }
    Info "ZITADEL_URL in .env is back to its value from before the external setup"
    # Compose prefers the shell to .env, so a value left from the external setup would still win.
    if ($external -and "$env:ZITADEL_URL".TrimEnd('/') -ceq $external) {
        $env:ZITADEL_URL = $null
        Write-Host "  [!] If this terminal has ZITADEL_URL set to $external, clear it: `$env:ZITADEL_URL = `$null" -ForegroundColor Yellow
    }
}

# -- Which Zitadel: the local one (default) or an existing external one --------
# Checked before anything else, so a wrong value stops with nothing created or started.
$deploymentSetting = Get-Setting 'ZITADEL_DEPLOYMENT'
$demoUsersSetting  = Get-Setting 'BOOTSTRAP_DEMO_USERS'
$zitadelMode = if ($deploymentSetting) { $deploymentSetting } else { 'local' }
if ($zitadelMode -cnotin 'local', 'external') {
    Fail "ZITADEL_DEPLOYMENT must be 'local' or 'external' (empty means local)."
}
$demoUsers = if ($demoUsersSetting) { $demoUsersSetting } elseif ($zitadelMode -eq 'local') { 'true' } else { 'false' }
if ($demoUsers -cnotin 'true', 'false') { Fail "BOOTSTRAP_DEMO_USERS must be 'true' or 'false'." }

# Passed to the bootstrap container only when set, so a value from the environment reaches it and
# an unset one never hides the value in .env.local.
$bootstrapEnv = @()
if ($deploymentSetting) {
    $env:ZITADEL_DEPLOYMENT = $deploymentSetting
    $bootstrapEnv += '-e', 'ZITADEL_DEPLOYMENT'
}
if ($demoUsersSetting) {
    $env:BOOTSTRAP_DEMO_USERS = $demoUsersSetting
    $bootstrapEnv += '-e', 'BOOTSTRAP_DEMO_USERS'
}

if ($zitadelMode -eq 'external') {
    $externalUrl = Get-Setting 'ZITADEL_URL'
    if (-not $externalUrl) {
        Fail "ZITADEL_DEPLOYMENT=external needs ZITADEL_URL, the https:// address of your Zitadel."
    }
    if ($externalUrl -cnotmatch '^https://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?/?$') {
        Fail "ZITADEL_URL must be an https:// address with a host and no path, for example https://my-instance.zitadel.cloud"
    }
    # Set in the environment because docker-compose.yml builds the backend's Zitadel endpoints from it.
    $env:ZITADEL_URL = $externalUrl.TrimEnd('/')
    $bootstrapEnv += '-e', 'ZITADEL_URL'

    # Handed to docker by name only, so the token is never on a command line.
    $setupPat = Get-Setting 'ZITADEL_SETUP_PAT'
    if ($setupPat) {
        $env:ZITADEL_SETUP_PAT = $setupPat
        $bootstrapEnv += '-e', 'ZITADEL_SETUP_PAT'
    } elseif (-not (Get-EnvLocalSetting 'ZITADEL_KEY_JSON')) {
        Fail "The first run against an external Zitadel needs ZITADEL_SETUP_PAT, a service user's token."
    }
    $setupPat = ''
}

Write-Host ""
Write-Host "  =============================================" -ForegroundColor Cyan
Write-Host "   OpenWind Setup" -ForegroundColor Cyan
Write-Host "  =============================================" -ForegroundColor Cyan
Write-Host ""

# ── Deployment config — override via environment for hosted deployments ──────
if (-not $env:ZITADEL_EXTERNAL_DOMAIN) { $env:ZITADEL_EXTERNAL_DOMAIN = 'localhost' }
if (-not $env:ZITADEL_HOST_PORT)       { $env:ZITADEL_HOST_PORT = '8080' }
if (-not $env:ZITADEL_EXTERNALSECURE)  { $env:ZITADEL_EXTERNALSECURE = 'false' }
if (-not $env:ZITADEL_TLS_MODE)        { $env:ZITADEL_TLS_MODE = 'disabled' }

if ($env:ZITADEL_EXTERNALSECURE -eq 'true') {
    $zitadelBrowserUrl = "https://$($env:ZITADEL_EXTERNAL_DOMAIN)"
} elseif ($env:ZITADEL_EXTERNAL_DOMAIN -ne 'localhost') {
    $zitadelBrowserUrl = "http://$($env:ZITADEL_EXTERNAL_DOMAIN):$($env:ZITADEL_HOST_PORT)"
} else {
    $zitadelBrowserUrl = "http://localhost:$($env:ZITADEL_HOST_PORT)"
}
if ($zitadelMode -eq 'external') { $zitadelBrowserUrl = $env:ZITADEL_URL }
$adminUiPort = if ($env:ADMIN_UI_HOST_PORT) { $env:ADMIN_UI_HOST_PORT } else { '3001' }
$openwindUrl = if ($env:APP_URL) { $env:APP_URL } else { "http://localhost:$adminUiPort" }

if ($zitadelMode -eq 'external') {
    Banner "Step 1/4  Using the existing Zitadel at $($env:ZITADEL_URL)"
    Ok "No local Zitadel is created or started"

    Banner "Step 2/4  Preparing the Docker network"
    Set-Location $owDir
    $env:COMPOSE_PROJECT_NAME = $owProjectName
    # docker-compose.yml declares this network external; normally the local Zitadel creates it.
    # Relaxed error handling for the same reason as the volume check below.
    $prevEAP = $ErrorActionPreference
    $ErrorActionPreference = 'SilentlyContinue'
    docker network inspect openwind_zitadel *> $null
    $networkExists = ($LASTEXITCODE -eq 0)
    $ErrorActionPreference = $prevEAP
    if ($networkExists) {
        Info "Network openwind_zitadel already exists"
    } else {
        # Labelled as the local Zitadel's own network: Compose refuses one without these labels, which would
        # block a later switch back to ZITADEL_DEPLOYMENT=local.
        docker network create --label com.docker.compose.network=openwind_zitadel --label "com.docker.compose.project=$zitaProjectName" openwind_zitadel | Out-Null
        if ($LASTEXITCODE -ne 0) { Fail "Could not create the Docker network openwind_zitadel" }
        Ok "Created the Docker network openwind_zitadel"
    }
    Write-Host ""
} else {
# The local path, down to the matching brace before step 3, keeps its original indentation.

# ── Generated secrets (one-time, kept in .env.local) ─────────────────────────
# If .env.local already has these (re-run scenario), reuse them: Zitadel's
# existing volume only works with the values it was created with.
$zitadelMasterkey     = Get-EnvLocalValue 'ZITADEL_MASTERKEY'
$zitadelAdminPassword = Get-EnvLocalValue 'ZITADEL_ADMIN_PASSWORD'

if (-not $zitadelMasterkey -or -not $zitadelAdminPassword) {
    # Never remove an old volume here. It holds every Zitadel user, and a missing .env.local does
    # not prove it is stale. Only this checkout's volume: another checkout has its own project name.
    $zitaDbVolume = "${zitaProjectName}_zitadel_db_data"
    # docker writes to stderr and exits non-zero when the volume doesn't exist
    # (the common case on a truly fresh machine) — with $ErrorActionPreference
    # = 'Stop', PowerShell turns that into a terminating error even with
    # 2>$null, so temporarily relax it just for this check.
    $prevEAP = $ErrorActionPreference
    $ErrorActionPreference = 'SilentlyContinue'
    docker volume inspect $zitaDbVolume *> $null
    $volumeExists = ($LASTEXITCODE -eq 0)
    $ErrorActionPreference = $prevEAP
    if ($volumeExists) {
        Fail (@(
            "The Zitadel volume $zitaDbVolume exists, but .env.local does not have both ZITADEL_MASTERKEY and ZITADEL_ADMIN_PASSWORD for it."
            "      To keep its users, restore .env.local and run setup again."
            "      If setup has never finished here, it has no users to keep yet."
            "      To start over and DELETE all its users, run:"
            "        docker compose -f `"$(Join-Path $zitaDir 'docker-compose.yml')`" -p $zitaProjectName down"
            "        docker volume rm $zitaDbVolume"
        ) -join "`n")
    }

    if (-not $zitadelMasterkey) { $zitadelMasterkey = New-RandomToken 32 }
    # 22 random alphanumeric chars + "@!" suffix satisfies Zitadel's default
    # complexity policy (upper/lower/number/symbol) and avoids $ / % that would
    # get mangled by Docker Compose variable interpolation.
    if (-not $zitadelAdminPassword) { $zitadelAdminPassword = (New-RandomToken 22) + '@!' }
}

$env:ZITADEL_MASTERKEY      = $zitadelMasterkey
$env:ZITADEL_ADMIN_PASSWORD = $zitadelAdminPassword

# Step 1 -- Create ../zitadel/ and write docker-compose.yml
Banner "Step 1/4  Setting up Zitadel identity provider"

if (-not (Test-Path $zitaDir)) {
    New-Item -ItemType Directory -Force $zitaDir | Out-Null
    New-Item -ItemType Directory -Force $outputDir | Out-Null
    Ok "Created $zitaDir"
} else {
    Info "Zitadel directory already exists -- skipping creation"
}

$genPatSrcFwd = $genPatSrc -replace '\\', '/'
$outputDirFwd = $outputDir -replace '\\', '/'

$composeYml = Get-Content $template -Raw
$composeYml = $composeYml -replace '__GEN_PAT_SRC__', $genPatSrcFwd
$composeYml = $composeYml -replace '__OUTPUT_DIR__', $outputDirFwd
$composeYml = $composeYml -replace '__PROJECT_NAME__', $zitaProjectName

$composePath = Join-Path $zitaDir 'docker-compose.yml'
Set-Content -Path $composePath -Value $composeYml -Encoding utf8
Ok "docker-compose.yml written to $zitaDir"

# Step 2 -- Start Zitadel and generate PAT
Banner "Step 2/4  Starting Zitadel and generating bootstrap PAT"
Info "(First boot takes 60-90s while Zitadel initialises)"
Write-Host ""

# Saved before Zitadel starts, because its volume only works with these values: a run that fails
# after this point can simply be repeated.
Initialize-EnvLocal
if (-not (Get-EnvLocalValue 'ZITADEL_MASTERKEY')) {
    Add-Content -Path $envLocal -Value "`nZITADEL_MASTERKEY=$zitadelMasterkey"
}
if (-not (Get-EnvLocalValue 'ZITADEL_ADMIN_PASSWORD')) {
    Add-Content -Path $envLocal -Value "`nZITADEL_ADMIN_PASSWORD=$zitadelAdminPassword"
}

Set-Location $zitaDir
# Switch to the zitadel project name -- COMPOSE_PROJECT_NAME (env var) beats a
# compose file's own `name:` field, so leaving owProjectName set here would
# silently redirect Zitadel's volume onto the openwind project instead.
$env:COMPOSE_PROJECT_NAME = $zitaProjectName

docker compose up -d
if ($LASTEXITCODE -ne 0) { Fail "Failed to start Zitadel containers" }

if (Test-Path $patFile) { Remove-Item $patFile -Force }

docker compose --profile setup run --rm ow-zita-setup
if ($LASTEXITCODE -ne 0) { Fail "PAT generation failed -- check: docker compose logs zitadel" }

Set-Location $owDir
# Switch back to the openwind project name for all subsequent commands.
$env:COMPOSE_PROJECT_NAME = $owProjectName

if (-not (Test-Path $patFile)) { Fail "PAT file not found at $patFile -- gen-pat.mjs did not complete" }
$pat = (Get-Content $patFile -Raw).Trim()
if ([string]::IsNullOrEmpty($pat)) { Fail "PAT file is empty" }

Remove-Item $patFile -Force
Ok "PAT received (in memory -- not stored on disk)"
Write-Host ""
$bootstrapEnv = @('-e', "ZITADEL_SETUP_PAT=$pat") + $bootstrapEnv
}

# Step 3 -- Run OpenWind bootstrap
Banner "Step 3/4  Running OpenWind bootstrap"
if ($demoUsers -eq 'true') {
    Info "(Migrations, seed data, Zitadel OIDC config, demo users)"
} else {
    Info "(Migrations, seed data, Zitadel OIDC config)"
}
Write-Host ""

Initialize-EnvLocal

docker compose up -d postgres pgbouncer redis
if ($LASTEXITCODE -ne 0) { Fail "Failed to start infrastructure containers" }

docker compose --profile bootstrap run --build @bootstrapEnv --rm bootstrap
if ($LASTEXITCODE -ne 0) { Fail "Bootstrap failed -- check the output above" }

if ($zitadelMode -eq 'external') {
    Save-ComposeUrl $env:ZITADEL_URL
    Ok "Saved ZITADEL_URL in .env, where docker compose reads it"
} else {
    Restore-ComposeUrl
}

$pat = ''
$bootstrapEnv = @()
$env:ZITADEL_SETUP_PAT = $null

# Step 4 -- Start app containers
Banner "Step 4/4  Starting app containers"

docker compose up -d --force-recreate ow-backend ow-frontend
if ($LASTEXITCODE -ne 0) {
    Write-Host "  [!] Could not start app containers automatically." -ForegroundColor Yellow
    Write-Host "      Run manually: docker compose up -d ow-backend ow-frontend" -ForegroundColor Yellow
}

Ok "App containers started"

Write-Host ""
Write-Host "  =============================================" -ForegroundColor Green
Write-Host "   Done!" -ForegroundColor Green
Write-Host ""
Write-Host "   OpenWind:  $openwindUrl" -ForegroundColor White
Write-Host "   Zitadel:   $zitadelBrowserUrl" -ForegroundColor White
Write-Host "  =============================================" -ForegroundColor Green
Write-Host ""
if ($zitadelMode -eq 'local') {
    Write-Host "   Zitadel admin (identity provider console):" -ForegroundColor White
    Write-Host "     owZitadelAdmin@openwind.local / $zitadelAdminPassword" -ForegroundColor White
    Write-Host ""
}
Write-Host "   OpenWind app:" -ForegroundColor White
if ($demoUsers -eq 'true') {
    Write-Host "     owAdmin / OpenWind1234!   (admin)" -ForegroundColor White
    Write-Host "     owUser  / OpenWind1234!   (user)" -ForegroundColor White
} else {
    Write-Host "     No demo users were created. Create a user in Zitadel and grant it" -ForegroundColor White
    Write-Host "     the `"admin`" role on the OpenWind project, then sign in." -ForegroundColor White
}
Write-Host ""
if ($zitadelMode -eq 'external') {
    Write-Host "   ZITADEL_URL is saved in .env, so 'docker compose ...' keeps using your Zitadel." -ForegroundColor White
    Write-Host "   Git tracks that file: do not commit this change." -ForegroundColor White
    if (Get-EnvLocalSetting 'ZITADEL_SETUP_PAT') {
        Write-Host "   ZITADEL_SETUP_PAT is still in .env.local, because setup could not save a key." -ForegroundColor White
        Write-Host "   Remove it yourself: it can change everything its service user can." -ForegroundColor White
    }
    Write-Host ""
}
Write-Host "   This checkout's Docker Compose project: $owProjectName" -ForegroundColor DarkGray
Write-Host "   (isolated per checkout path -- safe to run alongside other clones." -ForegroundColor DarkGray
Write-Host "    For ad-hoc 'docker compose ...' commands in a new terminal, run:" -ForegroundColor DarkGray
Write-Host "    `$env:COMPOSE_PROJECT_NAME = '$owProjectName')" -ForegroundColor DarkGray
Write-Host ""
