import { first, type Params } from "../data";
import { Explorer } from "./explorer";

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const mint = first((await searchParams).mint)?.slice(0, 44) ?? "";
  return <>
    <header className="chankeel-title"><div><h1>MadeOnSol tools</h1><p>Run a free endpoint and inspect the response alongside Keel’s token data. The MadeOnSol API key is stored on the server.</p></div></header>
    <Explorer mint={mint} />
  </>;
}
