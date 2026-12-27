import Link from "next/link";
import { ArrowLeft, Construction, Zap } from "lucide-react";
import { FloatingLetters } from "@/components/home/floating-letters";
export function ModePlaceholder({ title, description, solo = false }: { title: string; description: string; solo?: boolean }) {
  return <div className={`placeholder-shell${solo ? " solo-placeholder" : ""}`}><FloatingLetters /><main className="placeholder-content"><span className="placeholder-icon">{solo ? <Zap size={32} /> : <Construction size={32} />}</span><p className="eyebrow">Наскоро на потег</p><h1>{title}</h1><p>{description}</p><p className="phase-note">Овој режим е во подготовка и сè уште не е достапен.</p><Link href="/" className="back-link"><ArrowLeft size={19} /> Назад кон почетна</Link></main></div>;
}
