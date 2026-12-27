import type { Metadata } from "next";
import { AudioProvider } from "@/components/settings/audio-provider";
import "./globals.css";

export const metadata: Metadata = {
  title: "Брза Географија — Една буква. Безброј можности.",
  description: "Твојата омилена игра со букви и категории. Собери ја екипата за Брза Географија или испробај го своето знаење сам.",
};
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="mk"><body><AudioProvider>{children}</AudioProvider></body></html>;
}
