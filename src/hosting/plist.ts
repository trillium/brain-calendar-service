// Rendering one launchd job as plist XML. Pure: text in, text out.
//
// Every value is XML-escaped, so a path or label with markup characters cannot
// change the plist's structure.

const escapeXml = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const str = (value: string): string => `<string>${escapeXml(value)}</string>`;

const dict = (entries: Record<string, string>): string =>
  `<dict>${Object.entries(entries)
    .map(([k, v]) => `<key>${escapeXml(k)}</key>${str(v)}`)
    .join("")}</dict>`;

interface PlistSpec {
  readonly label: string;
  readonly args: readonly string[];
  readonly env: Record<string, string>;
  readonly workingDirectory: string;
  readonly stdout: string;
  readonly stderr: string;
  /** `keepAlive` for servers; an interval in seconds for periodic jobs. */
  readonly schedule: "keepAlive" | number;
}

export const renderPlist = (spec: PlistSpec): string => {
  const schedule =
    spec.schedule === "keepAlive"
      ? "<key>RunAtLoad</key><true/>\n  <key>KeepAlive</key><true/>"
      : `<key>RunAtLoad</key><true/>\n  <key>StartInterval</key><integer>${spec.schedule}</integer>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${str(spec.label)}
  <key>ProgramArguments</key>
  <array>${spec.args.map(str).join("")}</array>
  <key>WorkingDirectory</key>${str(spec.workingDirectory)}
  <key>EnvironmentVariables</key>${dict(spec.env)}
  ${schedule}
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key>${str(spec.stdout)}
  <key>StandardErrorPath</key>${str(spec.stderr)}
</dict>
</plist>
`;
};
