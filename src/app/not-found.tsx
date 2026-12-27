import Link from "next/link";
import { ArrowLeft } from "lucide-react";
export default function NotFound() {
  return <main className="placeholder-shell"><div className="placeholder-content"><p className="eyebrow">Непозната дестинација</p><h1>Страницата не е пронајдена.</h1><p>Врати се на почетната страница и избери каде продолжуваш.</p><Link className="back-link" href="/"><ArrowLeft size={19} />Назад кон почетна</Link></div></main>;
}
