"use client";

import { SessionProvider } from "next-auth/react";
import TemporaryStudentSessionGuard from '../components/auth/TemporaryStudentSessionGuard';

export function AuthProvider({ children }: { children: React.ReactNode }) {
  return <SessionProvider><TemporaryStudentSessionGuard>{children}</TemporaryStudentSessionGuard></SessionProvider>;
}
