import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Fraunces, Inter } from "next/font/google";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const fraunces = Fraunces({ subsets: ["latin"], variable: "--font-fraunces", weight: ["300","400","500","600"] });
import { StoreProvider } from "@/lib/store";
import AuthGate from "@/components/AuthGate";
import OfflineStatus from "@/components/OfflineStatus";

export const metadata: Metadata = {
  title: "StockTrack",
  description: "Stock, purchase and sales entries for your business",
  manifest: "/manifest.json",
  icons: { icon: "/icon.svg" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0A0A0C",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`${inter.variable} ${fraunces.variable}`}>
      <body>
        <StoreProvider>
          <OfflineStatus />
          <AuthGate>{children}</AuthGate>
        </StoreProvider>
      </body>
    </html>
  );
}
