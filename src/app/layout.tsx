import "./globals.css";
import "./hallmark-tokens.css";
import "./hallmark.css";
import Providers from "./providers";
import ThemeProvider, { THEME_BOOT_SCRIPT } from "./components/theme";
import type { Metadata } from "next";
import { Inter, Sora, JetBrains_Mono } from "next/font/google";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const sora = Sora({
  subsets: ["latin"],
  weight: ["400", "600", "700", "800"],
  variable: "--font-sora",
  display: "swap",
});

const jetbrains = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains",
  display: "swap",
});

export const metadata: Metadata = {
  title: "KARMA — level up your life",
  description: "Gamified task management: earn XP, keep streaks, rank up.",
  keywords: ["productivity", "task management", "gamification", "XP", "streaks"],
  icons: {
    icon: "/skar-app-icon.png",
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${inter.variable} ${sora.variable} ${jetbrains.variable}`}
    >
      <body>
        {/* Apply persisted skin/mode before first paint (no theme flash). */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        <ThemeProvider>
          <Providers>{children}</Providers>
        </ThemeProvider>
      </body>
    </html>
  );
}
