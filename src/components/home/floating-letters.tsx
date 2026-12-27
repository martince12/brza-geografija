import type { CSSProperties } from "react";
import { MACEDONIAN_ALPHABET } from "@/constants/game";
export function FloatingLetters() {
  return <div className="letter-field" aria-hidden="true">{MACEDONIAN_ALPHABET.map((letter, index) => (
    <span key={letter} style={{ left: `${(index * 37 + 3) % 97}%`, top: `${(index * 23 + 4) % 95}%`, "--duration": `${20 + index % 7 * 3}s`, "--delay": `${-index * 2}s`, "--opacity": .035 + index % 3 * .015, fontSize: `${20 + index % 4 * 8}px` } as CSSProperties}>{letter}</span>
  ))}</div>;
}
