import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Base Flashblocks Demo | Dwellir",
  description:
    "Visualize Base flashblocks pre-confirmations vs standard block finality, powered by Dwellir RPC infrastructure.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          href="https://fonts.googleapis.com/css2?family=Ubuntu:wght@400;600;700&family=Roboto:wght@400;600;700&family=Roboto+Mono:wght@400;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="next-dark-theme">{children}</body>
    </html>
  );
}
