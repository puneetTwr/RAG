"use client";

import { useRouter } from "next/navigation";
import { api, type User } from "@/lib/api";

export function AppShell({ user }: { user: User }) {
  const router = useRouter();
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-2">
        <span className="font-semibold">DocChat</span>
        <div className="flex items-center gap-3 text-sm text-slate-600">
          <span>{user.email}</span>
          <button
            onClick={async () => {
              await api.logout();
              router.replace("/login");
            }}
            className="rounded px-2 py-1 hover:bg-slate-100"
          >
            Sign out
          </button>
        </div>
      </header>
    </div>
  );
}
