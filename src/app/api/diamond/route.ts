import { readBoard } from "@/lib/diamond/board";

export const dynamic = "force-dynamic";
export async function GET() {
  const board = await readBoard();
  return Response.json(board, {
    status: board.warning && !board.rows.length ? 503 : 200,
    headers: { "Cache-Control": "private, no-store" },
  });
}
