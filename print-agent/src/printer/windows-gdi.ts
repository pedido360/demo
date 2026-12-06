import { randomUUID } from "node:crypto";
import { CupsSubmissionUncertainError } from "./cups.js";
import { spawn } from "node:child_process";

export class WindowsSubmissionUncertainError extends CupsSubmissionUncertainError {
  constructor(message: string) {
    super(message);
    this.name = "WindowsSubmissionUncertainError";
  }
}

export interface WindowsPrinterInfo {
  name: string;
  isDefault: boolean;
  status: string;
  driverName: string;
  portName: string;
}

const wait = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

async function runPowerShell(
  script: string,
  timeoutMs = 20000
): Promise<string> {
  const encoded = Buffer.from(script, "utf16le").toString("base64");

  return new Promise((resolve, reject) => {
    const child = spawn(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        encoded,
      ],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }
    );

    let stdout = "";
    let stderr = "";

    const timeout = setTimeout(() => {
      child.kill();
      reject(new WindowsSubmissionUncertainError(
        "Windows no respondió a tiempo. El trabajo pudo haber sido enviado."
      ));
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });

    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });

    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code !== 0) {
        reject(new Error(stderr.trim() || "Error de impresión de Windows."));
        return;
      }
      resolve(stdout.trim());
    });
  });
}

export async function listPrinters(): Promise<WindowsPrinterInfo[]> {
  const script = `
$ErrorActionPreference = 'Stop'
$printers = @(Get-Printer | Select-Object Name, DriverName, PortName, PrinterStatus)
$printers | ConvertTo-Json -Compress
`;

  const output = await runPowerShell(script);
  if (!output) return [];

  const parsed = JSON.parse(output) as
    | Array<Record<string, unknown>>
    | Record<string, unknown>;

  const entries = Array.isArray(parsed) ? parsed : [parsed];

  return entries.map((printer) => ({
    name: String(printer.Name ?? ""),
    isDefault: false,
    status: String(printer.PrinterStatus ?? "Unknown"),
    driverName: String(printer.DriverName ?? ""),
    portName: String(printer.PortName ?? ""),
  })).filter((printer) => printer.name.length > 0);
}

export async function printText(
  printerName: string,
  content: string
): Promise<string> {
  if (!printerName.trim()) {
    throw new Error("No hay una impresora seleccionada.");
  }

  const documentName = `Pedidos360-${randomUUID()}`;

  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

$printer = ${psQuote(printerName)}
$documentName = ${psQuote(documentName)}
$content = ${psQuote(content)}

$source = @'
using System;
using System.Drawing;
using System.Drawing.Printing;

public static class Pedidos360GdiPrinter {
    public static void Print(string printer, string document, string content) {
        using (PrintDocument doc = new PrintDocument()) {
            doc.PrinterSettings.PrinterName = printer;
            doc.DocumentName = document;

            if (!doc.PrinterSettings.IsValid)
                throw new InvalidOperationException(
                    "La impresora seleccionada no está disponible."
                );

            doc.DefaultPageSettings.Margins = new Margins(5, 5, 5, 5);

            using (Font normalFont = new Font("Consolas", 11))
            using (Font bigFont = new Font("Consolas", 16, FontStyle.Bold))
            using (StringFormat format =
                new StringFormat(StringFormat.GenericTypographic)) {

                const string bigOn = "[[P360_BIG_ON]]";
                const string bigOff = "[[P360_BIG_OFF]]";

                string[] rawLines = content.Replace("\\r", "").Split('\\n');
                var printLines = new System.Collections.Generic.List<
                    System.Tuple<string, bool>>();

                foreach (string rawLine in rawLines) {
                    bool isBig = rawLine.Contains(bigOn);
                    string cleanLine = rawLine
                        .Replace(bigOn, "")
                        .Replace(bigOff, "");
                    printLines.Add(System.Tuple.Create(cleanLine, isBig));
                }

                int lineIndex = 0;
                bool linesWrapped = false;

                doc.PrintPage += (sender, e) => {
                    RectangleF bounds = e.MarginBounds;

                    if (!linesWrapped) {
                        var wrappedLines = new System.Collections.Generic.List<
                            System.Tuple<string, bool>>();

                        foreach (var originalLine in printLines) {
                            Font font = originalLine.Item2 ? bigFont : normalFont;
                            var elements = new System.Collections.Generic.List<string>();
                            var enumerator =
                                System.Globalization.StringInfo.GetTextElementEnumerator(
                                    originalLine.Item1);

                            while (enumerator.MoveNext())
                                elements.Add(enumerator.GetTextElement());

                            var currentElements = new System.Collections.Generic.List<string>();

                            foreach (string element in elements) {
                                string candidate =
                                    string.Concat(currentElements.ToArray()) + element;

                                float candidateWidth = e.Graphics.MeasureString(
                                    candidate.Length == 0 ? " " : candidate,
                                    font,
                                    format
                                ).Width;

                                if (candidateWidth <= bounds.Width ||
                                    currentElements.Count == 0) {
                                    currentElements.Add(element);
                                    continue;
                                }

                                int lastWhitespace = -1;
                                for (int i = 0; i < currentElements.Count; i++) {
                                    if (string.IsNullOrWhiteSpace(currentElements[i]))
                                        lastWhitespace = i;
                                }

                                if (lastWhitespace >= 0) {
                                    var completed = currentElements.GetRange(
                                        0, lastWhitespace + 1);
                                    wrappedLines.Add(System.Tuple.Create(
                                        string.Concat(completed.ToArray()),
                                        originalLine.Item2));

                                    currentElements = currentElements.GetRange(
                                        lastWhitespace + 1,
                                        currentElements.Count - lastWhitespace - 1);
                                } else {
                                    wrappedLines.Add(System.Tuple.Create(
                                        string.Concat(currentElements.ToArray()),
                                        originalLine.Item2));
                                    currentElements.Clear();
                                }

                                currentElements.Add(element);
                            }

                            wrappedLines.Add(System.Tuple.Create(
                                string.Concat(currentElements.ToArray()),
                                originalLine.Item2));
                        }

                        printLines.Clear();
                        printLines.AddRange(wrappedLines);
                        linesWrapped = true;
                    }

                    float y = bounds.Top;

                    while (lineIndex < printLines.Count) {
                        var line = printLines[lineIndex];
                        Font font = line.Item2 ? bigFont : normalFont;

                        SizeF measured = e.Graphics.MeasureString(
                            line.Item1.Length == 0 ? " " : line.Item1,
                            font,
                            (int)Math.Ceiling(bounds.Width),
                            format
                        );

                        float lineHeight = Math.Max(
                            font.GetHeight(e.Graphics),
                            measured.Height
                        );

                        if (y + lineHeight > bounds.Bottom && y > bounds.Top)
                            break;

                        e.Graphics.DrawString(
                            line.Item1,
                            font,
                            Brushes.Black,
                            new RectangleF(bounds.Left, y, bounds.Width, lineHeight),
                            format
                        );

                        y += lineHeight;
                        lineIndex++;
                    }

                    e.HasMorePages = lineIndex < printLines.Count;
                };

                doc.Print();
            }
        }
    }
}
'@

Add-Type -TypeDefinition $source -ReferencedAssemblies System.Drawing.dll
[Pedidos360GdiPrinter]::Print($printer, $documentName, $content)
Write-Output ("P360DOC:" + $documentName)
`;

  let output: string;

  try {
    output = await runPowerShell(script, 60000);
  } catch (error) {
    if (error instanceof WindowsSubmissionUncertainError) throw error;
    throw new WindowsSubmissionUncertainError(
      `No se pudo confirmar el envío al controlador Windows: ${
        error instanceof Error ? error.message : "Error desconocido"
      }`
    );
  }

  const match = output.match(/P360DOC:(Pedidos360-[a-f0-9-]+)/i);

  if (!match?.[1]) {
    throw new WindowsSubmissionUncertainError(
      "Windows no devolvió el identificador del documento."
    );
  }

  return match[1];
}

export function extractWindowsRequestId(
  printerName: string,
  output: string
): string | null {
  if (!printerName.trim()) return null;
  const match = output.match(/^(Pedidos360-[a-f0-9-]+)$/i);
  return match?.[1] ?? null;
}

export async function waitForWindowsCompletion(
  printerName: string,
  requestId: string,
  timeoutMs = 30000,
  pollIntervalMs = 1500
): Promise<boolean> {
  if (!printerName.trim() || !/^Pedidos360-[a-f0-9-]+$/i.test(requestId)) {
    throw new Error("Impresora o identificador Windows inválido.");
  }

  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const script = `
$ErrorActionPreference = 'Stop'
$events = @(Get-WinEvent -FilterHashtable @{
    LogName = 'Microsoft-Windows-PrintService/Operational'
    Id = 307
    StartTime = (Get-Date).AddMinutes(-10)
} -MaxEvents 500 -ErrorAction SilentlyContinue)

$match = $events | Where-Object {
    $_.Properties.Count -ge 5 -and
    [string]$_.Properties[1].Value -eq ${psQuote(requestId)} -and
    [string]$_.Properties[4].Value -eq ${psQuote(printerName)}
} | Select-Object -First 1

if ($null -ne $match) {
    Write-Output '{"completed":true}'
} else {
    Write-Output '{"completed":false}'
}
`;

    const output = await runPowerShell(script, 15000);
    const result = JSON.parse(output) as { completed: boolean };

    if (result.completed) return true;

    await wait(Math.min(pollIntervalMs, Math.max(0, deadline - Date.now())));
  }

  return false;
}
