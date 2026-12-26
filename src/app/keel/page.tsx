import { redirect } from "next/navigation";
// The redesigned Keel home lives at "/".
export default function Page() {
  redirect("/");
}
