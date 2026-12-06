// The Microsoft Store's Linger, installed and opened the way Windows runs it
// (#372).
//
// A Store app runs inside its package: Windows gives it an identity, keeps
// what it writes to its own folders and registry apart, and gives it links,
// sign-in starts and notifications only through what the package declares.
// So the same program can behave differently from the download's. This
// installs the package (signed with a throwaway certificate made here, since
// the Store signs the real one), starts it as the Start menu would, and,
// over WebView2's debugging port, asks it what a person would:
//
// - it runs as the package, with the package's identity;
// - its updater leaves updating to the Store;
// - Settings' "start Linger when I sign in" reaches what Windows starts;
// - a `linger://` link from a browser reaches it;
// - a notification goes out;
// - where its files land.
//
// Each step's verdict is printed and kept, and the check fails at the end if
// any failed. Runs on a disposable Windows runner only, with no account and
// no server, after the download's copy has been uninstalled (two copies
// would both answer `linger://`). Usage:
//   node client/scripts/windows-store-check.mjs <package.msix> <evidence dir>
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { connect, createServer } from "node:net";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { seconds, waitFor } from "./webview2-wait.mjs";

assert.equal(process.platform, "win32", "Run this check on an ephemeral Windows runner");
assert.equal(process.env.GITHUB_ACTIONS, "true", "This check installs a package and trusts a certificate on a disposable runner only");
const [msix, outputArg] = process.argv.slice(2);
assert(msix && outputArg, "Supply the .msix and an empty evidence directory");
const output = resolve(outputArg);
await mkdir(output, { recursive: true });

const sleep = (ms) => new Promise((settle) => setTimeout(settle, ms));
const PROGRAM = "linger-client.exe";
const NAME = "MattGuenther.Linger";

/** Each step's verdict: true passed, false failed, null only recorded. */
const results = [];
function verdict(step, ok, detail) {
  results.push({ step, ok, detail });
  const mark = ok === null ? "NOTE" : ok ? "PASS" : "FAIL";
  console.log(`${mark} ${step}${detail === undefined ? "" : `: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}

/**
 * Runs PowerShell, giving its output; throws with what it said on failure.
 * `windows` runs Windows PowerShell 5.1, the one that can load Windows'
 * own (WinRT) types; PowerShell 7 can't.
 */
function ps(script, { windows = false } = {}) {
  const run = spawnSync(windows ? "powershell" : "pwsh", ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference='Stop'; ${script}`], { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`PowerShell failed (${run.status}): ${(run.stderr || run.stdout).trim()}`);
  return run.stdout.trim();
}

/**
 * What the sign-in screen's "Server or link" box holds once a link with
 * `code` in it arrives: the list window takes an offered link itself and
 * puts it there (core/offeredLink.ts), so asking the shell for it afterwards
 * finds nothing. "none" if it never comes.
 */
async function inBox(page, code) {
  return page.waitForFunction((code) => {
    const box = [...document.querySelectorAll("input")].find((input) => input.value.includes(code));
    return box?.value ?? null;
  }, code, { timeout: 20_000, polling: 250 }).then((handle) => handle.jsonValue(), (error) => `none (${error.message.split("\n")[0]})`);
}

/**
 * Whether nothing answers on `port` any more: refused, and only refused.
 * Windows takes about 2 s to refuse a closed port on this computer (it
 * tries again after the first refusal), so a try gives up after 5 s; one
 * that hears nothing by then, or another error, counts as still there, and
 * `waitFor` tries again within its own limit.
 */
function refused(port) {
  return new Promise((settle) => {
    const socket = connect(port, "127.0.0.1");
    socket.setTimeout(5000, () => {
      socket.destroy();
      settle(false);
    });
    socket.once("connect", () => {
      socket.destroy();
      settle(false);
    });
    socket.once("error", (error) => settle(error.code === "ECONNREFUSED"));
  });
}

/** Runs one probe; a probe that throws is a failed step, and the rest still run. */
async function probe(step, run) {
  try {
    await run();
  } catch (error) {
    verdict(step, false, error.message);
  }
}

const policyKeys = [];
let browser;
let installed;
try {
  // Sign a copy with a certificate whose subject is the Store's publisher,
  // trusted on this runner only, and install it.
  installed = JSON.parse(ps(`
    $subject = 'CN=DC7DC41E-DAA5-46EF-B3F2-0F1BFDAB68EE'
    $cert = New-SelfSignedCertificate -Type Custom -Subject $subject -KeyUsage DigitalSignature -FriendlyName 'Linger Store check, throwaway' -CertStoreLocation Cert:\\CurrentUser\\My -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
    $secret = ConvertTo-SecureString -String 'throwaway' -Force -AsPlainText
    Export-PfxCertificate -Cert $cert -FilePath '${output}\\check.pfx' -Password $secret | Out-Null
    Export-Certificate -Cert $cert -FilePath '${output}\\check.cer' | Out-Null
    Import-Certificate -FilePath '${output}\\check.cer' -CertStoreLocation Cert:\\LocalMachine\\TrustedPeople | Out-Null
    $signtool = (Get-ChildItem "\${env:ProgramFiles(x86)}\\Windows Kits\\10\\bin\\*\\x64\\signtool.exe" | Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1).FullName
    Copy-Item '${resolve(msix)}' '${output}\\signed.msix'
    & $signtool sign /q /fd SHA256 /f '${output}\\check.pfx' /p throwaway '${output}\\signed.msix' | Out-Null
    if ($LASTEXITCODE) { throw "signtool failed: $LASTEXITCODE" }
    Add-AppxPackage '${output}\\signed.msix'
    Get-AppxPackage ${NAME} | Select-Object PackageFamilyName, PackageFullName, InstallLocation, @{n='Version';e={$_.Version.ToString()}} | ConvertTo-Json`));
  verdict("The package installs", Boolean(installed?.PackageFamilyName), installed);
  const family = installed.PackageFamilyName;
  const aumid = `${family}!Linger`;

  // WebView2's debugging port, by machine policy for this program only
  // (as windows-hidden-check.mjs: an elevated app ignores WEBVIEW2_*
  // variables, and a packaged one doesn't see this shell's anyway).
  const listener = createServer();
  await new Promise((settle) => listener.listen(0, "127.0.0.1", settle));
  const port = listener.address().port;
  await new Promise((settle) => listener.close(settle));
  const key = "HKLM\\Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments";
  assert.notEqual(spawnSync("reg", ["query", key, "/v", PROGRAM], { stdio: "ignore" }).status, 0,
    `Refusing to replace an existing WebView2 policy for ${PROGRAM}`);
  const set = spawnSync("reg", ["add", key, "/v", PROGRAM, "/t", "REG_SZ", "/d", `--remote-debugging-port=${port}`, "/f"], { encoding: "utf8" });
  assert.equal(set.status, 0, set.stderr);
  policyKeys.push(key);

  // Started as the Start menu starts it.
  ps(`Start-Process 'shell:AppsFolder\\${aumid}'`);
  const { got: pid } = await waitFor("The packaged app never started", () => {
    const found = ps(`Get-Process linger-client -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '${installed.InstallLocation}*' } | Select-Object -First 1 -ExpandProperty Id`);
    return found ? Number(found) : null;
  }, { within: 60_000, every: 500 });
  const identity = ps(`
    Add-Type -Namespace Linger -Name Package -MemberDefinition '[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern int GetPackageFullName(IntPtr process, ref uint length, System.Text.StringBuilder name);'
    $process = Get-Process -Id ${pid}
    $length = [uint32]0
    [Linger.Package]::GetPackageFullName($process.Handle, [ref]$length, $null) | Out-Null
    $name = New-Object System.Text.StringBuilder ([int]$length)
    $code = [Linger.Package]::GetPackageFullName($process.Handle, [ref]$length, $name)
    if ($code -eq 0) { $name.ToString() } else { "none ($code)" }`);
  verdict("It runs as the package", identity === installed.PackageFullName, identity);

  const alive = () => {
    if (!ps(`Get-Process -Id ${pid} -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id`)) {
      throw new Error("The packaged app exited");
    }
  };
  const answered = await waitFor("The packaged app's WebView2 debugging port didn't answer",
    () => chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 1000 }), { check: alive });
  browser = answered.got;
  console.log(`WebView2 answered after ${seconds(answered.took)}`);
  const context = browser.contexts()[0];
  const { got: page } = await waitFor("The list window's page is missing",
    () => context.pages().find((candidate) => candidate.url().startsWith("http://tauri.localhost") && !candidate.url().includes("window=")),
    { check: alive });
  await page.waitForLoadState("domcontentloaded");
  await page.waitForFunction(() => Boolean(window.__TAURI_INTERNALS__?.invoke), null, { timeout: 30_000 });
  verdict("The list window opens", true, page.url());

  const invoke = (command, args = {}) => page.evaluate(
    ([command, args]) => window.__TAURI_INTERNALS__.invoke(command, args)
      .then((value) => ({ value }), (error) => ({ error: String(error?.message ?? error) })),
    [command, args]);

  // The Store updates a Store app; Linger's own updater would install the
  // download's setup.exe beside it.
  await probe("The updater leaves updating to the Store", async () => {
    const update = await invoke("update_check");
    verdict("The updater leaves updating to the Store", update.value?.kind === "managed", update);
  });

  // Starting at sign-in: what Settings says, and what Windows will start.
  // A packaged program's Run value would land in the package's own copy of
  // the registry, which nothing reads at sign-in; Windows starts it through
  // the startup task its manifest declares, whose state (2 on, 0 off) it
  // keeps under the package's SystemAppData.
  await probe("Start at sign-in", async () => {
    const task = () => {
      // The key can be there before its State value is: no value reads as none.
      const said = ps(`(Get-ItemProperty 'HKCU:\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\SystemAppData\\${family}\\LingerAtSignIn' -ErrorAction SilentlyContinue).State`);
      return said === "" ? null : Number(said);
    };
    const before = await invoke("autostart_state");
    verdict("Settings starts with start-at-sign-in off", before.value?.on === false && task() !== 2, { settings: before, task: task() });
    const on = await invoke("autostart_set", { on: true });
    verdict("Turning it on enables the package's startup task", on.value?.on === true && task() === 2, { settings: on, task: task() });
    const off = await invoke("autostart_set", { on: false });
    verdict("Turning it off again", off.value?.on === false && task() !== 2, { settings: off, task: task() });
    const runKey = spawnSync("reg", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", "/v", "Linger"], { encoding: "utf8" });
    verdict("No Run value left behind", runKey.status !== 0, runKey.status === 0 ? runKey.stdout.trim() : "none");
  });

  // A notification, and whether Windows kept it for the package: the
  // package's own app ID is the only one a packaged program's notification
  // goes out under. Windows PowerShell's own first, to tell a runner that
  // keeps no notifications from a notification that went nowhere.
  await probe("A notification goes out", async () => {
    const kept = (id) => Number(ps(`
      $null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
      @([Windows.UI.Notifications.ToastNotificationManager]::History.GetHistory('${id}')).Count`, { windows: true }));
    const POWERSHELL = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";
    ps(`
      $null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
      $null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
      $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
      $xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text>Baseline</text></binding></visual></toast>')
      [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${POWERSHELL}').Show((New-Object Windows.UI.Notifications.ToastNotification $xml))`, { windows: true });
    const shown = await invoke("show_notification", { title: "Linger", body: "The Store check's notification", open: null });
    await sleep(2000);
    const baseline = kept(POWERSHELL);
    const linger = kept(aumid);
    if (baseline === 0) {
      verdict("A notification goes out (this runner keeps none, so only that it raised no error)", shown.error === undefined, { shown, baseline, linger });
    } else {
      verdict("A notification goes out under the package's app ID", shown.error === undefined && linger > 0, { shown, baseline, linger });
    }
  });

  // "Open in Linger": a link from a browser reaches the running app.
  await probe("A linger:// link reaches it", async () => {
    // What the package told Windows, and every copy of the program the link
    // starts, with what it was given, while the second copy hands it over.
    const declared = ps(`
      $manifest = Get-AppxPackage ${NAME} | Get-AppxPackageManifest
      @($manifest.Package.Applications.Application.Extensions.Extension | ForEach-Object { $_.Category }) -join ', '`);
    const started = ps(`
      Start-Process 'linger://invite?server=linger.example&code=STORECHECK'
      $seen = @{}
      foreach ($tick in 1..60) {
        foreach ($process in @(Get-CimInstance Win32_Process -Filter "Name = 'linger-client.exe'")) {
          $seen[[string]$process.ProcessId] = $process.CommandLine
        }
        Start-Sleep -Milliseconds 100
      }
      $seen | ConvertTo-Json -Compress`);
    verdict("What a link starts", null, { declared, started: JSON.parse(started || "{}") });
    const linked = await inBox(page, "STORECHECK");
    verdict("A linger:// link reaches the running app, in the sign-in box", linked === "https://linger.example/invite/STORECHECK", linked);
    const copies = ps(`@(Get-Process linger-client -ErrorAction SilentlyContinue).Count`);
    verdict("One copy runs after the link", copies === "1", copies);
  });

  // Where its files went: the package's own folder, or the user's.
  await probe("Where its files are", async () => {
    const files = ps(`
      $places = [ordered]@{
        roaming = "$env:APPDATA\\com.linger.desktop"
        local = "$env:LOCALAPPDATA\\com.linger.desktop"
        package = "$env:LOCALAPPDATA\\Packages\\${family}"
      }
      $found = [ordered]@{}
      foreach ($place in $places.GetEnumerator()) {
        $found[$place.Key] = if (Test-Path $place.Value) { @(Get-ChildItem $place.Value -Recurse -Depth 3 -Name | Select-Object -First 25) } else { 'missing' }
      }
      $found | ConvertTo-Json -Depth 4 -Compress`);
    verdict("Where its files are", null, JSON.parse(files));
  });

  // A link with Linger closed: Windows starts it, and what it hands over.
  await probe("A linger:// link starts it when it's closed", async () => {
    await browser.close().catch(() => {});
    browser = undefined;
    ps(`Get-Process linger-client -ErrorAction SilentlyContinue | Stop-Process -Force`);
    // WebView2's own processes hold the debugging port and the data folder,
    // and can outlive the app: the next copy needs both. Gone means none of
    // them left, and nothing answering on the port.
    await waitFor("The closed copy's WebView2 stayed", () => ps(`@(Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" | Where-Object { $_.CommandLine -like '*com.linger.desktop*' }).Count`) === "0",
      { within: 30_000, every: 250 });
    await waitFor("The closed copy's debugging port still answered", () => refused(port), { within: 30_000, every: 250 });
    ps(`Start-Process 'linger://invite?server=linger.example&code=COLDSTART'`);
    const { got: started } = await waitFor("A link started no Linger", () => {
      const found = ps(`Get-CimInstance Win32_Process -Filter "Name = 'linger-client.exe'" | Select-Object -First 1 ProcessId, CommandLine | ConvertTo-Json -Compress`);
      return found ? JSON.parse(found) : null;
    }, { within: 30_000, every: 250 });
    verdict("What the link started with", null, started);
    const { got: again } = await waitFor("The started copy's WebView2 debugging port didn't answer",
      () => chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 1000 }));
    browser = again;
    const { got: page } = await waitFor("The started copy's list window is missing",
      () => browser.contexts()[0]?.pages().find((candidate) => candidate.url().startsWith("http://tauri.localhost") && !candidate.url().includes("window=")));
    await page.waitForFunction(() => Boolean(window.__TAURI_INTERNALS__?.invoke), null, { timeout: 30_000 });
    const offered = await inBox(page, "COLDSTART");
    verdict("A link starts Linger with it, in the sign-in box", offered === "https://linger.example/invite/COLDSTART", offered);
  });
} catch (error) {
  verdict("The check ran to the end", false, error.message);
} finally {
  await browser?.close().catch(() => {});
  spawnSync("pwsh", ["-NoProfile", "-Command", "Get-Process linger-client -ErrorAction SilentlyContinue | Stop-Process -Force"], { stdio: "ignore" });
  for (const key of policyKeys) spawnSync("reg", ["delete", key, "/v", PROGRAM, "/f"], { stdio: "ignore" });
  if (installed?.PackageFullName) spawnSync("pwsh", ["-NoProfile", "-Command", `Remove-AppxPackage '${installed.PackageFullName}'`], { stdio: "inherit" });
  await writeFile(resolve(output, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
}

const failed = results.filter((result) => result.ok === false);
if (failed.length) {
  console.error(`${failed.length} step(s) failed: ${failed.map((result) => result.step).join("; ")}`);
  process.exit(1);
}
