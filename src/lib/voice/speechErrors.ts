/** Convert platform recognizer codes into actionable, non-diagnostic chat copy. */
export function speechRecognitionErrorMessage(error: string): string {
  switch (error.trim().toLowerCase()) {
    case "not-allowed":
    case "service-not-allowed":
    case "permission-denied":
      return "Microphone access is blocked. Allow it in your browser or device settings, or type your request instead.";
    case "recognition-start-timeout":
      return "The microphone did not become ready in time. Wait a moment and try again, or type your request instead.";
    case "audio-capture":
    case "audio-capture-failed":
      return "I can’t access a microphone right now. Check that one is connected, or type your request instead.";
    case "network":
    case "network-timeout":
      return "Speech recognition couldn’t connect. Check your connection or type your request instead.";
    case "language-not-supported":
      return "Speech recognition doesn’t support the selected language. You can type your request instead.";
    default:
      return "Speech recognition couldn’t start. You can type your request instead.";
  }
}
