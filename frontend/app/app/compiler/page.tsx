"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function CompilerRedirect() {
  const router = useRouter();

  useEffect(() => {
    router.replace("/app/coding");
  }, [router]);

  return null;
}
