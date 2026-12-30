import { spawn, spawnSync } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { read, write } from "./hermes.mjs";

const xml = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const quote = (s) => '"' + s.replace(/[\\"]/g, "\\$&").replaceAll("%", "%%").replaceAll("$", "$$$$") + '"';
export function service({ mac, home, name, args, cwd, path, hermes, log }) {
  const vars = { PATH: path, HERMES_HOME: hermes };
  if (mac) {
    const label = "app.baselynos." + name;
    return {
      file: join(home, "Library", "LaunchAgents", label + ".plist"),
      label,
      text: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${args.map((s) => "<string>" + xml(s) + "</string>").join("")}</array>
<key>WorkingDirectory</key><string>${xml(cwd)}</string>
<key>EnvironmentVariables</key><dict>${Object.entries(vars)
        .map(([k, v]) => "<key>" + k + "</key><string>" + xml(v) + "</string>")
        .join("")}</dict>
<key>KeepAlive</key><true/><key>RunAtLoad</key><true/>
<key>StandardOutPath</key><string>${xml(log)}</string>
<key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>
`,
    };
  }
  return {
    file: join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "systemd", "user", name + ".service"),
    label: name,
    text: `[Unit]
Description=Baselyn OS (${name})
After=network-online.target
[Service]
WorkingDirectory=${cwd.replaceAll("%", "%%")}
Environment=${Object.entries(vars)
      .map(([k, v]) => quote(k + "=" + v))
      .join(" ")}
ExecStart=${args.map(quote).join(" ")}
Restart=always
RestartSec=4
[Install]
WantedBy=default.target
`,
  };
}

export function run(cmd, args, required = true) {
  const result = spawnSync(cmd, args, { stdio: ["ignore", "ignore", "inherit"], timeout: 120000 });
  if (required && result.status !== 0) throw Error(cmd + " did not finish");
  return result.status === 0;
}
/** Opens a file in the owner's browser: whether it could. `xdg-open` can stay for as long as the browser it started, so
 *  it is let go rather than waited for (ending it would close the browser). */
export function show(mac, file, wsl = false, begin = spawn, patience = 3000) {
  return new Promise((done) => {
    const options = { detached: true, stdio: "ignore" };
    // WSL translates the path for Windows (/p). Never put the sign-in link or a path in PowerShell code.
    const child = wsl
      ? begin("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Invoke-Item -LiteralPath $env:BASELYN_OPEN"], {
          ...options,
          env: { ...process.env, BASELYN_OPEN: file, WSLENV: "BASELYN_OPEN/p" },
        })
      : begin(mac ? "open" : "xdg-open", [file], options);
    const still = setTimeout(done, patience, true);
    const over = (ok) => (clearTimeout(still), done(ok));
    child.once("error", () => over(false));
    child.once("exit", (code) => over(code === 0));
    child.unref();
  });
}

const domain = "gui/" + process.getuid();
export function manage(mac, unit, action, changed = false, invoke = run) {
  const { file, label } = unit;
  const target = domain + "/" + label;
  const loaded = () => invoke("launchctl", ["print", target], false);
  const system = (...args) => invoke("systemctl", ["--user", ...args]);
  if (action === "check") return mac ? loaded() : invoke("systemctl", ["--user", "is-active", "--quiet", label], false);
  if (action === "remove") {
    if (mac) {
      if (loaded()) invoke("launchctl", ["bootout", target]);
    } else if (existsSync(file)) system("disable", "--now", label);
    if (existsSync(file)) unlinkSync(file);
    if (!mac) system("daemon-reload");
    return;
  }
  const rewrite = read(file) !== unit.text;
  if (rewrite) write(file, unit.text);
  if (mac) {
    if (rewrite && loaded()) invoke("launchctl", ["bootout", target]);
    if (!loaded()) invoke("launchctl", ["bootstrap", domain, file]);
    else if (changed) invoke("launchctl", ["kickstart", "-k", target]);
  } else {
    if (rewrite) system("daemon-reload");
    system("enable", label);
    system(changed || rewrite ? "restart" : "start", label);
  }
}
