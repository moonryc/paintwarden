export type TextShareResult = "shared" | "copied" | "cancelled" | "fallback";

type ShareEnvironment = {
  secure: boolean;
  navigator: Pick<Navigator, "share" | "canShare" | "clipboard">;
  document: Document;
};

// Called only after a user requests sharing/copying. Do not focus a text input:
// select() is enough for the legacy copy command, and the temporary field is removed.
function legacyCopy(text: string, document: Document): boolean {
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.tabIndex = -1;
  field.setAttribute("aria-hidden", "true");
  Object.assign(field.style, { position: "fixed", top: "0", left: "-9999px", opacity: "0" });
  try {
    document.body.appendChild(field);
    field.select();
    return typeof document.execCommand === "function" && document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
  }
}

/** A denied/unavailable browser API is not a terminal error: keep the text available. */
export async function shareText(
  data: { title: string; text: string },
  preferShare = true,
  environment: ShareEnvironment = {
    secure: window.isSecureContext,
    navigator: window.navigator,
    document: window.document,
  },
): Promise<TextShareResult> {
  const { secure, navigator, document } = environment;
  if (preferShare && secure && typeof navigator.share === "function") {
    try {
      if (typeof navigator.canShare !== "function" || navigator.canShare(data)) {
        await navigator.share(data);
        return "shared";
      }
    } catch (error) {
      // Dismissing the native share sheet is intentional, not a request to copy.
      if (error instanceof Error && error.name === "AbortError") return "cancelled";
    }
  }
  if (secure && typeof navigator.clipboard?.writeText === "function") {
    try {
      await navigator.clipboard.writeText(data.text);
      return "copied";
    } catch {
      // Permissions, policy or transient activation may prevent modern copying.
    }
  }
  return legacyCopy(data.text, document) ? "copied" : "fallback";
}
