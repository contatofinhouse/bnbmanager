import { NextRequest, NextResponse } from "next/server";
import { verifySessionToken } from "@/lib/auth";
import {
  getContacts,
  upsertContacts,
  deleteContact,
  GuestContact,
} from "@/lib/contacts-store";

export const dynamic = "force-dynamic";

function isAuthorized(request: NextRequest): boolean {
  const token = request.cookies.get("bnb_admin_session")?.value;
  return verifySessionToken(token);
}

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  try {
    const result = await getContacts();
    return NextResponse.json({
      success: true,
      contacts: result.contacts,
      storageType: result.storageType,
      total: result.contacts.length,
    });
  } catch (err: any) {
    console.error("GET /api/admin/contacts error:", err);
    return NextResponse.json({ error: err.message || "Erro ao carregar contatos." }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  try {
    const body = await request.json();
    const contacts: GuestContact[] = Array.isArray(body.contacts)
      ? body.contacts
      : body.contact
      ? [body.contact]
      : [];

    if (contacts.length === 0) {
      return NextResponse.json({ error: "Nenhum contato enviado." }, { status: 400 });
    }

    const result = await upsertContacts(contacts);
    return NextResponse.json({
      success: true,
      contacts: result.contacts,
      addedCount: result.addedCount,
      updatedCount: result.updatedCount,
      total: result.contacts.length,
      storageType: result.storageType,
    });
  } catch (err: any) {
    console.error("POST /api/admin/contacts error:", err);
    return NextResponse.json({ error: err.message || "Erro ao salvar contatos." }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  try {
    const body = await request.json();
    const id = String(body.id || "").trim();
    if (!id) {
      return NextResponse.json({ error: "ID do contato ausente." }, { status: 400 });
    }

    const result = await deleteContact(id);
    return NextResponse.json({
      success: true,
      contacts: result.contacts,
      storageType: result.storageType,
      total: result.contacts.length,
    });
  } catch (err: any) {
    console.error("DELETE /api/admin/contacts error:", err);
    return NextResponse.json({ error: err.message || "Erro ao remover contato." }, { status: 500 });
  }
}
