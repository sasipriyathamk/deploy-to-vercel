import type { Metadata } from "next";
import Chanakya from "./dashboard";
import "./chanakya.css";

export const metadata: Metadata = { title: "Chanakya · Keel", description: "Keel tokens that reached 90 confidence and their observed performance." };

export default function ChanakyaPage() {
  return <Chanakya />;
}
