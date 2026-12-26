import { C } from "../theme";
import { ChatIcon } from "./ChatIcon";
import { Spinner } from "./TopBar";

// Every action in a workout modal's footer is this tall, icon or words.
export const ACTION_HEIGHT = 44;

// The planned-workout modal's marks (2026-12-26, the athlete's ask), drawn like
// ChatIcon: stroke only, in currentColor. Each is 16 units tall (y 4 to 20), and
// the chat mark (14 units) is drawn at CHAT_SIZE, so all come out the same height.
const SIZE = 22;
const CHAT_SIZE = 25;
const PATHS = {
  // A watch with its straps and hands.
  device: ["M7 7.5h10v9H7z", "M8.5 7.5l1-3.5h5l1 3.5", "M8.5 16.5l1 3.5h5l1-3.5", "M12 10v2l1.6 1"],
  // An arrow down into a tray.
  download: ["M12 4v11", "M7 10.5l5 5 5-5", "M4 16v4h16v-4"],
  check: ["M5 12.5l4.5 4.5L19 7.5"],
};

export type ActionIcon = keyof typeof PATHS | "chat";

// A square icon button. `label` is both the tooltip and the name a screen
// reader gives it, so it must say what the button does on its own.
export function IconButton({
  icon,
  label,
  onClick,
  background = C.action,
  busy = false,
  disabled = false,
  dimmed = disabled,
}: {
  icon: ActionIcon;
  label: string;
  onClick: () => void;
  background?: string;
  busy?: boolean;
  disabled?: boolean;
  dimmed?: boolean;
}) {
  const off = busy || disabled;
  return (
    <button
      onClick={off ? undefined : onClick}
      disabled={off}
      title={label}
      aria-label={label}
      style={{ cursor: off ? "default" : "pointer", background, opacity: dimmed ? 0.45 : busy ? 0.7 : 1, border: "none", borderRadius: 8, width: ACTION_HEIGHT, height: ACTION_HEIGHT, flex: "none", padding: 0, display: "flex", alignItems: "center", justifyContent: "center", color: C.onAction }}
    >
      {busy ? <Spinner /> : icon === "chat" ? <ChatIcon size={CHAT_SIZE} /> : (
        <svg width={SIZE} height={SIZE} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ display: "block" }}>
          {PATHS[icon].map((d) => (
            <path key={d} d={d} />
          ))}
        </svg>
      )}
    </button>
  );
}
