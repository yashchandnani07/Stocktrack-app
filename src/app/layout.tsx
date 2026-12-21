import type { Metadata, Viewport } from "next";
import "./globals.css";
import { StoreProvider } from "@/lib/store";
import AuthGate from "@/components/AuthGate";
import ServiceWorker from "@/components/ServiceWorker";

export const metadata: Metadata = {
  title: "StockTrack",
  description: "Stock in and stock out entries for your business",
  manifest: "/manifest.json",
  icons: { icon: "/icon.svg" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#166534",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <StoreProvider>
          <ServiceWorker />
          <AuthGate>{children}</AuthGate>
        </StoreProvider>
      </body>
    </html>
  );
}
