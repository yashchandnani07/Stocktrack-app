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
  description: "Stock in and stock out entries for your business",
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
      <head>
        {/* Apply the last login's saved font size + theme before first
            paint (values must match src/lib/fontSize.ts and
            src/lib/theme.ts). The store re-applies the confirmed
            user's appearance once the session loads. */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "try{var u=localStorage.getItem('stocktrack:snapshot:last-user');" +
              "var s={small:0.94,default:1.06,large:1.18,xlarge:1.32};" +
              "var o=u&&localStorage.getItem('stocktrack:font-size:v1:'+u);" +
              "if(o&&s[o]){document.documentElement.style.setProperty('--st-font-scale',String(s[o]));" +
              "document.documentElement.dataset.fontSize=o;}" +
              "var t=u&&localStorage.getItem('stocktrack:theme:v1:'+u);" +
              "if(t&&['dark','light','cream','forest','slate'].indexOf(t)>=0)" +
              "document.documentElement.dataset.theme=t;}catch(e){}",
          }}
        />
      </head>
      <body>
        <StoreProvider>
          <OfflineStatus />
          <AuthGate>{children}</AuthGate>
        </StoreProvider>
      </body>
    </html>
  );
}
