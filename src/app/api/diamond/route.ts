import { readBoard } from "@/lib/diamond/board";
import { compactBoard } from "@/lib/diamond/compact";
export const dynamic = "force-dynamic";
export async function GET(request:Request) {
  const url=new URL(request.url);
  const mint=url.searchParams.get("mint");
  const full=url.searchParams.get("full")==="1";
  if(mint&&!/^[a-zA-Z0-9]{1,64}$/.test(mint))return Response.json({error:"Invalid mint"},{status:400});
  const board=await readBoard();
  const headers={"Cache-Control":"private, no-cache",ETag:`W/"diamond-v2-${board.updatedAt}-${board.warning?"delayed":"ok"}-${mint??(full?"full":"summary")}"`};
  if(board.warning && !board.rows.length) return Response.json(board,{status:503,headers});
  if(request.headers.get("if-none-match")===headers.ETag) return new Response(null,{status:304,headers});
  if(mint) {
    const row=board.rows.find(r=>r.mint===mint);
    const research=board.research?.find(r=>r.mint===mint)??null;
    return row||research?Response.json({updatedAt:board.updatedAt,row:row??null,research},{headers}):Response.json({error:"Not in retained radar scope"},{status:404,headers});
  }
  return Response.json(full?board:compactBoard(board),{headers});
}
