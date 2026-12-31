import { FloatingLetters } from "@/components/home/floating-letters";
import { PlayMenu } from "@/components/home/play-menu";
import { Navbar } from "@/components/layout/navbar";
import { Globe2, Zap } from "lucide-react";
import { CompletedGames } from "@/features/game/completed-games";

export default function Home() {
  return <div className="home-shell">
    <FloatingLetters /><Navbar />
    <main id="main-content" className="home-main">
      <section className="hero" aria-labelledby="game-title">
        <div className="eyebrow"><span /> Една буква. Безброј можности.</div>
        <div className="wordmark-wrap">
          <div className="orbit orbit-one" aria-hidden="true" /><div className="orbit orbit-two" aria-hidden="true" />
          <span className="letter-tile tile-one" aria-hidden="true">Б</span><span className="letter-tile tile-two" aria-hidden="true">Г</span>
          <h1 id="game-title" className="wordmark"><span>БРЗА<Zap aria-hidden="true" /></span><strong>ГЕОГРАФИЈА<span className="title-dot">.</span></strong></h1>
        </div>
        <p className="hero-description">Собери ја екипата. Размрдај го знаењето.<br /><span>Кој прв ќе се сети?</span></p>
      </section>
      <PlayMenu />
      <CompletedGames />
    </main>
    <footer className="home-footer"><span><Globe2 size={15} aria-hidden="true" /> Цел свет, една буква.</span><span>Создадено за добра дружба <span className="footer-star">✦</span></span></footer>
  </div>;
}
