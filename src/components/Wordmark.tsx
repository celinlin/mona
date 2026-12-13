export function Wordmark({ size = 22 }: { size?: number }) {
  return (
    <span className="display leading-none select-none" style={{ fontSize: size }} aria-label="mona.">
      mona<span className="text-sage">.</span>
    </span>
  );
}
