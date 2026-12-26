import "./style.css";
export const metadata = {
  title: "Keel · Solana desk",
  robots: { index: false, follow: false },
};
export default function Layout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
