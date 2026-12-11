"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { ApiError, api, type User } from "@/lib/api";

export default function Home() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .me()
      .then(({ user }) => setUser(user))
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) router.replace("/login");
        else setError("Can't reach the server. Is the API running on port 4000?");
      });
  }, [router]);

  if (error) return <p className="p-8 text-sm text-red-700">{error}</p>;
  if (!user) return <p className="p-8 text-sm text-slate-500">Loading…</p>;
  return <AppShell user={user} />;
}
