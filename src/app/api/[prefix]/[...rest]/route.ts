// ============================================================
// src/app/api/[prefix]/[...rest]/route.ts
// Catch-all for unknown / enumerated API paths.
// Always returns the identical generic 404.
// ============================================================

import { notFound } from '@/lib/api-helpers';

export async function GET() { return notFound(); }
export async function POST() { return notFound(); }
export async function PATCH() { return notFound(); }
export async function PUT() { return notFound(); }
export async function DELETE() { return notFound(); }
