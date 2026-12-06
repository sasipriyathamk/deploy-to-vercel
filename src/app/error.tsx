"use client";

export default function Error({ error }: { error: Error & { digest?: string } }) {
  const quota = /quota|suspend|comput(?:e)?[\s_-]*limit|compute time/i.test(error.message);
  return (
    <main className="wrap">
      <div className="card empty">
        <h1>{quota ? "Database limit reached" : "Something went wrong"}</h1>
        <p className="dim">
          {quota
            ? "The database is refusing queries. Upgrade the Neon plan in Vercel Storage, or switch the database after copying data."
            : "Please refresh and try again."}
        </p>
      </div>
    </main>
  );
}
