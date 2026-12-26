import { Capacitor, registerPlugin } from "@capacitor/core";

const native = registerPlugin<{
  writeClipboard(options: { text: string }): Promise<void>;
  readClipboard(): Promise<{ text: string }>;
  shareChat(options: { markdown: string; filename: string }): Promise<void>;
}>("KarmaShare");

export async function writeClipboard(text: string) {
  if (Capacitor.isPluginAvailable("KarmaShare")) return native.writeClipboard({ text });
  await navigator.clipboard.writeText(text);
}

export async function readClipboard() {
  if (Capacitor.isPluginAvailable("KarmaShare")) return (await native.readClipboard()).text;
  return navigator.clipboard.readText();
}

export async function shareChatMarkdown(markdown: string) {
  const filename = `karma-chat-${Date.now()}.md`;
  if (Capacitor.isPluginAvailable("KarmaShare")) return native.shareChat({ markdown, filename });
  const file = new File([markdown], filename, { type: "text/markdown" });
  if (typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
    await navigator.share({ files: [file] });
    return;
  }
  const url = URL.createObjectURL(file);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
