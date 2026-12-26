import { redirect } from "next/navigation";
export default async function SurvivalRedirect({searchParams}:{searchParams:Promise<Record<string,string|undefined>>}) {
 const p=await searchParams;
 redirect("/fresh"+(p.state?"?state="+encodeURIComponent(p.state):""));
}
