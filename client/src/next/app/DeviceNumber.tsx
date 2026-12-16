import "./DeviceNumber.css";

/**
 * The two digits both devices show while one lets the other in (#1086), big
 * enough to check at arm's length. Looking at both is how somebody knows that
 * the device asking is the one in front of them.
 */
export function DeviceNumber({ number, size = "md" }: { number: number; size?: "md" | "lg" }) {
  return (
    <span className="nx-device-number" data-size={size} role="img" aria-label={`Number ${number}`}>
      {number}
    </span>
  );
}
