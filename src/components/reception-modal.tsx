"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import {
  X,
  UploadCloud,
  Copy,
  Check,
  Mail,
  Users,
  Plus,
  Trash2,
  Download,
  Phone,
  AlertCircle,
  CheckCircle2,
  Search,
  Loader2,
  RefreshCw,
} from "lucide-react";
import * as XLSX from "xlsx";
import {
  GuestContact,
  ContactSource,
  ContactStatus,
  cleanPhoneDigits,
  formatPhoneDisplay,
  formatWhatsAppUrl,
} from "@/lib/contacts-store";
import {
  parseBookingForReception,
  buildReceptionEmailText,
  getMonthTitlePt,
} from "@/lib/raw-parsers/reception-parser";

interface ReceptionModalProps {
  isOpen: boolean;
  onClose: () => void;
}

function getNextMonthKey(): string {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}`;
}

function formatDateBr(iso: string): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || "—";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

export function ReceptionModal({
  isOpen,
  onClose,
}: ReceptionModalProps): React.ReactElement | null {
  const [activeTab, setActiveTab] = useState<"email" | "contacts">("email");
  const [selectedMonth, setSelectedMonth] = useState<string>(getNextMonthKey());
  const [contacts, setContacts] = useState<GuestContact[]>([]);
  const [storageType, setStorageType] = useState<string>("");
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Manual entry form (Airbnb / Direct)
  const [manualApt, setManualApt] = useState<"flatincrivel-229" | "flatincrivel-320">("flatincrivel-229");
  const [manualSource, setManualSource] = useState<ContactSource>("airbnb");
  const [manualName, setManualName] = useState("");
  const [manualPhone, setManualPhone] = useState("");
  const [manualCheckin, setManualCheckin] = useState("");
  const [manualCheckout, setManualCheckout] = useState("");
  const [manualGuests, setManualGuests] = useState(2);
  const [manualStatus, setManualStatus] = useState<ContactStatus>("ativa");

  // CRM filters
  const [searchTerm, setSearchTerm] = useState("");
  const [filterStatus, setFilterStatus] = useState<"all" | "ativa" | "cancelada">("all");
  const [filterApt, setFilterApt] = useState<"all" | "flatincrivel-229" | "flatincrivel-320">("all");
  const [onlyWithPhone, setOnlyWithPhone] = useState(false);

  const loadContacts = async () => {
    setIsLoading(true);
    try {
      const res = await fetch(`/api/admin/contacts?_t=${Date.now()}`, { cache: "no-store" });
      if (res.ok) {
        const json = await res.json();
        setContacts(Array.isArray(json.contacts) ? json.contacts : []);
        setStorageType(json.storageType || "");
      }
    } catch (err) {
      console.error("Failed to load contacts:", err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setStatusMessage(null);
      loadContacts();
    }
  }, [isOpen]);

  // Pre-fill manual checkin month when month selector changes
  useEffect(() => {
    if (selectedMonth && (!manualCheckin || !manualCheckin.startsWith(selectedMonth))) {
      setManualCheckin(`${selectedMonth}-01`);
      setManualCheckout(`${selectedMonth}-03`);
    }
  }, [selectedMonth]);

  // Reservations for the selected month (229 and 320 only)
  const monthReservations = useMemo(() => {
    return contacts
      .filter(
        (c) =>
          (c.propertyId === "flatincrivel-229" || c.propertyId === "flatincrivel-320") &&
          c.checkin.startsWith(selectedMonth)
      )
      .sort((a, b) => a.checkin.localeCompare(b.checkin));
  }, [contacts, selectedMonth]);

  const monthActiveCount = monthReservations.filter((r) => r.status === "ativa").length;
  const monthCancelledCount = monthReservations.filter((r) => r.status === "cancelada").length;

  const emailText = useMemo(() => {
    return buildReceptionEmailText(monthReservations, selectedMonth);
  }, [monthReservations, selectedMonth]);

  // Filtered CRM contacts
  const filteredContacts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return contacts.filter((c) => {
      if (filterStatus !== "all" && c.status !== filterStatus) return false;
      if (filterApt !== "all" && c.propertyId !== filterApt) return false;
      if (onlyWithPhone && c.phoneClean.length < 8) return false;
      if (q) {
        const matchName = c.name.toLowerCase().includes(q);
        const matchPhone = (c.phone || "").toLowerCase().includes(q) || c.phoneClean.includes(q.replace(/\D/g, "") || "__none__");
        const matchRes = (c.reservationNumber || "").toLowerCase().includes(q);
        if (!matchName && !matchPhone && !matchRes) return false;
      }
      return true;
    });
  }, [contacts, filterStatus, filterApt, onlyWithPhone, searchTerm]);

  const stats = useMemo(() => {
    return {
      total: contacts.length,
      active: contacts.filter((c) => c.status === "ativa").length,
      cancelled: contacts.filter((c) => c.status === "cancelada").length,
      withPhone: contacts.filter((c) => c.phoneClean.length >= 8).length,
    };
  }, [contacts]);

  if (!isOpen) return null;

  const persistBatch = async (batch: GuestContact[], successPrefix: string) => {
    setIsSaving(true);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/admin/contacts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contacts: batch }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Erro ao salvar contatos.");
      }
      setContacts(json.contacts);
      setStorageType(json.storageType || "");
      let note = `${successPrefix} (${json.addedCount} novo(s), ${json.updatedCount} atualizado(s) na base WhatsApp).`;
      if (json.storageType === "local-memory") {
        note += " Aviso: Vercel Blob não conectado — exporte o CSV para backup.";
      }
      setStatusMessage({ type: "ok", text: note });
    } catch (err: any) {
      setStatusMessage({ type: "err", text: err.message || "Falha ao salvar contatos." });
    } finally {
      setIsSaving(false);
    }
  };

  const handleBookingFile = async (file: File) => {
    setStatusMessage(null);
    try {
      let text = "";
      const lowerName = file.name.toLowerCase();
      if (lowerName.endsWith(".xls") || lowerName.endsWith(".xlsx")) {
        const buffer = await file.arrayBuffer();
        const wb = XLSX.read(buffer, { type: "array", cellDates: true });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        text = XLSX.utils.sheet_to_csv(sheet);
      } else {
        text = await file.text();
      }

      if (!text.trim()) {
        setStatusMessage({ type: "err", text: "Arquivo vazio ou ilegível." });
        return;
      }

      const parsed = parseBookingForReception(text, selectedMonth);
      if (parsed.all.length === 0) {
        setStatusMessage({
          type: "err",
          text: "Nenhuma reserva encontrada no arquivo. Confira se é o relatório de reservas do Booking.",
        });
        return;
      }

      await persistBatch(
        parsed.all,
        `Booking importado: ${parsed.all.length} reserva(s) salvas na base (${parsed.withPhoneCount} com telefone); ${parsed.activeCount} ativa(s) e ${parsed.cancelledCount} cancelada(s) em ${getMonthTitlePt(selectedMonth)}`
      );
    } catch (err: any) {
      setStatusMessage({ type: "err", text: "Erro ao ler arquivo: " + err.message });
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleAddManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualName.trim() || !manualCheckin || !manualCheckout) {
      setStatusMessage({ type: "err", text: "Preencha nome, check-in e check-out." });
      return;
    }

    const phoneClean = cleanPhoneDigits(manualPhone);
    const id = `${manualSource}:${manualApt}:${manualCheckin}:${manualName
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "_")}`;

    const entry: GuestContact = {
      id,
      propertyId: manualApt,
      aptLabel: manualApt === "flatincrivel-229" ? "229" : "320",
      source: manualSource,
      name: manualName.trim(),
      phone: manualPhone.trim(),
      phoneClean,
      checkin: manualCheckin,
      checkout: manualCheckout,
      guests: manualGuests > 0 ? manualGuests : 1,
      status: manualStatus,
      rawStatus: manualStatus === "cancelada" ? "Cancelada (manual)" : "Confirmada",
      updatedAt: new Date().toISOString(),
    };

    await persistBatch([entry], `Reserva de ${entry.name} (${entry.aptLabel}) adicionada`);
    setManualName("");
    setManualPhone("");
    setManualGuests(2);
    setManualStatus("ativa");
  };

  const handleToggleStatus = async (item: GuestContact) => {
    const nextStatus: ContactStatus = item.status === "ativa" ? "cancelada" : "ativa";
    await persistBatch(
      [{ ...item, status: nextStatus, rawStatus: nextStatus === "cancelada" ? "Cancelada" : "OK" }],
      `${item.name} marcada como ${nextStatus}`
    );
  };

  const handleDeleteContact = async (item: GuestContact) => {
    if (!window.confirm(`Remover "${item.name}" da lista e da base de contatos?`)) return;
    setIsSaving(true);
    try {
      const res = await fetch("/api/admin/contacts", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id }),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setContacts(json.contacts);
        setStatusMessage({ type: "ok", text: `Contato "${item.name}" removido.` });
      }
    } catch (err: any) {
      setStatusMessage({ type: "err", text: err.message });
    } finally {
      setIsSaving(false);
    }
  };

  const handleCopyEmail = async () => {
    try {
      await navigator.clipboard.writeText(emailText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = emailText;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleDownloadTxt = () => {
    const blob = new Blob([emailText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `checkins-recepcao-${selectedMonth}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportContactsCsv = () => {
    const headers = [
      "Nome",
      "Telefone",
      "Telefone_WhatsApp",
      "Apto",
      "Origem",
      "Status",
      "Check-in",
      "Check-out",
      "Pessoas",
      "Reserva",
    ];
    const escape = (val: string | number | undefined) => {
      const s = String(val ?? "").replace(/"/g, '""');
      return `"${s}"`;
    };
    const rows = filteredContacts.map((c) => {
      const waNum = cleanPhoneDigits(c.phone || c.phoneClean);
      const formatted = formatPhoneDisplay(c.phone, waNum);
      return [
        escape(c.name),
        escape(formatted),
        escape(waNum),
        escape(c.aptLabel),
        escape(c.source),
        escape(c.status),
        escape(c.checkin),
        escape(c.checkout),
        escape(c.guests),
        escape(c.reservationNumber || ""),
      ].join(";");
    });
    const csv = "\uFEFF" + [headers.join(";"), ...rows].join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `contatos-whatsapp-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/50 backdrop-blur-xs p-3 sm:p-4 animate-in fade-in duration-150">
      <div className="w-full max-w-5xl max-h-[92vh] overflow-hidden flex flex-col rounded-xl border border-zinc-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 bg-zinc-50/70">
          <div className="flex items-center gap-2.5">
            <div className="rounded-lg bg-zinc-900 p-2 text-white">
              <Mail className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-bold text-zinc-950">
                Lista da Recepção &amp; Contatos WhatsApp
              </h3>
              <p className="text-[11px] text-zinc-500">
                Aptos 229 e 320 &bull; E-mail apenas com reservas ativas &bull; Base salva todos os contatos (ativos e cancelados)
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex items-center justify-between border-b border-zinc-200 px-5 bg-white">
          <div className="flex gap-1">
            <button
              onClick={() => setActiveTab("email")}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                activeTab === "email"
                  ? "border-zinc-950 text-zinc-950"
                  : "border-transparent text-zinc-500 hover:text-zinc-800"
              }`}
            >
              <Mail className="h-3.5 w-3.5" />
              <span>Lista da Recepção (E-mail)</span>
            </button>
            <button
              onClick={() => setActiveTab("contacts")}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                activeTab === "contacts"
                  ? "border-emerald-600 text-emerald-700"
                  : "border-transparent text-zinc-500 hover:text-zinc-800"
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              <span>Contatos WhatsApp ({stats.total})</span>
            </button>
          </div>
          {storageType && (
            <span className="hidden sm:inline text-[10px] font-mono text-zinc-400">
              storage: {storageType}
            </span>
          )}
        </div>

        {/* Status Toast */}
        {statusMessage && (
          <div
            className={`mx-5 mt-3 flex items-center gap-2 rounded-lg px-3 py-2 text-xs border ${
              statusMessage.type === "ok"
                ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                : "bg-rose-50 border-rose-200 text-rose-800"
            }`}
          >
            {statusMessage.type === "ok" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
            )}
            <span className="flex-1">{statusMessage.text}</span>
            <button
              onClick={() => setStatusMessage(null)}
              className="text-[11px] font-semibold opacity-70 hover:opacity-100 cursor-pointer"
            >
              OK
            </button>
          </div>
        )}

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {activeTab === "email" ? (
            <>
              {/* Top Controls: Month + Booking Dropzone */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <div className="rounded-lg border border-zinc-200 bg-zinc-50/60 p-4 flex flex-col justify-between">
                  <div>
                    <label className="block text-[11px] font-semibold uppercase tracking-wider text-zinc-600 mb-1.5">
                      Mês dos Check-ins
                    </label>
                    <input
                      type="month"
                      value={selectedMonth}
                      onChange={(e) => setSelectedMonth(e.target.value)}
                      className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm font-semibold text-zinc-900"
                    />
                  </div>
                  <div className="mt-3 flex items-center gap-2 text-[11px]">
                    <span className="rounded bg-emerald-100 text-emerald-800 px-2 py-0.5 font-semibold">
                      {monthActiveCount} ativa(s)
                    </span>
                    <span className="rounded bg-zinc-200 text-zinc-700 px-2 py-0.5 font-semibold">
                      {monthCancelledCount} cancelada(s)
                    </span>
                  </div>
                </div>

                <div
                  onDragEnter={(e) => {
                    e.preventDefault();
                    setDragActive(true);
                  }}
                  onDragLeave={(e) => {
                    e.preventDefault();
                    setDragActive(false);
                  }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragActive(false);
                    if (e.dataTransfer.files?.[0]) handleBookingFile(e.dataTransfer.files[0]);
                  }}
                  onClick={() => !isSaving && fileInputRef.current?.click()}
                  className={`lg:col-span-2 rounded-lg border-2 border-dashed p-4 flex items-center gap-4 cursor-pointer transition-colors ${
                    dragActive
                      ? "border-emerald-600 bg-emerald-50/60"
                      : "border-zinc-300 bg-zinc-50/50 hover:bg-zinc-100/70"
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,.xls,.xlsx"
                    className="hidden"
                    onChange={(e) => e.target.files?.[0] && handleBookingFile(e.target.files[0])}
                  />
                  <div className="rounded-full bg-white p-3 border border-zinc-200 shadow-2xs shrink-0">
                    {isSaving ? (
                      <Loader2 className="h-5 w-5 text-emerald-600 animate-spin" />
                    ) : (
                      <UploadCloud className="h-5 w-5 text-zinc-700" />
                    )}
                  </div>
                  <div className="text-xs">
                    <p className="font-semibold text-zinc-900">
                      Importar relatório de reservas do Booking (CSV / XLS / XLSX)
                    </p>
                    <p className="text-zinc-500 mt-0.5">
                      Separa automaticamente Apto 229 e 320, ignora canceladas no e-mail e salva{" "}
                      <strong className="text-zinc-700">todos os nomes e telefones</strong> (incluindo canceladas) na base WhatsApp.
                    </p>
                  </div>
                </div>
              </div>

              {/* Manual Add (Airbnb / Direct) */}
              <form
                onSubmit={handleAddManual}
                className="rounded-lg border border-zinc-200 bg-white p-4 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold text-zinc-900 flex items-center gap-1.5">
                    <Plus className="h-3.5 w-3.5 text-emerald-600" />
                    Adicionar reserva manualmente (Airbnb / Direta)
                  </h4>
                  <span className="text-[10px] text-zinc-400">
                    Salva automaticamente na lista e na base WhatsApp
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 text-xs">
                  <div>
                    <label className="block text-[10px] font-medium text-zinc-500 mb-0.5">Apto</label>
                    <select
                      value={manualApt}
                      onChange={(e) => setManualApt(e.target.value as any)}
                      className="w-full rounded border border-zinc-300 bg-white px-2 py-1.5 text-xs font-semibold"
                    >
                      <option value="flatincrivel-229">Apto 229</option>
                      <option value="flatincrivel-320">Apto 320</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-medium text-zinc-500 mb-0.5">Origem</label>
                    <select
                      value={manualSource}
                      onChange={(e) => setManualSource(e.target.value as ContactSource)}
                      className="w-full rounded border border-zinc-300 bg-white px-2 py-1.5 text-xs"
                    >
                      <option value="airbnb">Airbnb</option>
                      <option value="manual">Direta</option>
                      <option value="booking">Booking</option>
                    </select>
                  </div>

                  <div className="col-span-2">
                    <label className="block text-[10px] font-medium text-zinc-500 mb-0.5">Nome do(s) hóspede(s)</label>
                    <input
                      type="text"
                      value={manualName}
                      onChange={(e) => setManualName(e.target.value)}
                      placeholder="Ex: Maria Silva"
                      required
                      className="w-full rounded border border-zinc-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                  </div>

                  <div className="col-span-2 sm:col-span-2 lg:col-span-1">
                    <label className="block text-[10px] font-medium text-zinc-500 mb-0.5">Telefone</label>
                    <input
                      type="text"
                      value={manualPhone}
                      onChange={(e) => setManualPhone(e.target.value)}
                      placeholder="(11) 99999-9999"
                      className="w-full rounded border border-zinc-300 bg-white px-2 py-1.5 text-xs"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-medium text-zinc-500 mb-0.5">Check-in</label>
                    <input
                      type="date"
                      value={manualCheckin}
                      onChange={(e) => setManualCheckin(e.target.value)}
                      required
                      className="w-full rounded border border-zinc-300 bg-white px-1.5 py-1.5 text-xs"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-medium text-zinc-500 mb-0.5">Check-out</label>
                    <input
                      type="date"
                      value={manualCheckout}
                      onChange={(e) => setManualCheckout(e.target.value)}
                      required
                      className="w-full rounded border border-zinc-300 bg-white px-1.5 py-1.5 text-xs"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-3 text-xs">
                    <label className="inline-flex items-center gap-1.5">
                      <span className="text-[11px] text-zinc-600">Pessoas:</span>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={manualGuests}
                        onChange={(e) => setManualGuests(parseInt(e.target.value, 10) || 1)}
                        className="w-14 rounded border border-zinc-300 bg-white px-2 py-1 text-xs font-bold text-center"
                      />
                    </label>
                    <label className="inline-flex items-center gap-1.5">
                      <span className="text-[11px] text-zinc-600">Status:</span>
                      <select
                        value={manualStatus}
                        onChange={(e) => setManualStatus(e.target.value as ContactStatus)}
                        className="rounded border border-zinc-300 bg-white px-2 py-1 text-xs"
                      >
                        <option value="ativa">Ativa</option>
                        <option value="cancelada">Cancelada (só p/ CRM)</option>
                      </select>
                    </label>
                  </div>

                  <button
                    type="submit"
                    disabled={isSaving}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Adicionar à Lista
                  </button>
                </div>
              </form>

              {/* Two-column: Reservations Table + Email Preview */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* Month Reservations List */}
                <div className="rounded-lg border border-zinc-200 bg-white overflow-hidden flex flex-col">
                  <div className="px-3.5 py-2.5 bg-zinc-50 border-b border-zinc-200 flex items-center justify-between">
                    <span className="text-xs font-bold text-zinc-900">
                      Reservas de {getMonthTitlePt(selectedMonth)} ({monthReservations.length})
                    </span>
                    <button
                      onClick={loadContacts}
                      disabled={isLoading}
                      className="text-zinc-500 hover:text-zinc-900 cursor-pointer"
                      title="Recarregar"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`} />
                    </button>
                  </div>

                  <div className="max-h-72 overflow-y-auto divide-y divide-zinc-100">
                    {monthReservations.length === 0 ? (
                      <div className="p-6 text-center text-xs text-zinc-400">
                        Nenhuma reserva cadastrada para este mês ainda. Importe o relatório do Booking ou adicione uma reserva do Airbnb acima.
                      </div>
                    ) : (
                      monthReservations.map((r) => (
                        <div
                          key={r.id}
                          className={`px-3.5 py-2.5 text-xs flex items-center justify-between gap-2 ${
                            r.status === "cancelada" ? "bg-zinc-50/70 opacity-65" : ""
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                  r.propertyId === "flatincrivel-229"
                                    ? "bg-indigo-100 text-indigo-800"
                                    : "bg-sky-100 text-sky-800"
                                }`}
                              >
                                {r.aptLabel}
                              </span>
                              <span
                                className={`font-semibold truncate ${
                                  r.status === "cancelada" ? "line-through text-zinc-500" : "text-zinc-900"
                                }`}
                              >
                                {r.name}
                              </span>
                              <span className="text-[10px] uppercase text-zinc-400">{r.source}</span>
                            </div>
                            <div className="text-[11px] text-zinc-500 mt-0.5 flex flex-wrap gap-x-2">
                              <span>
                                {formatDateBr(r.checkin)} → {formatDateBr(r.checkout)}
                              </span>
                              <span>&bull;</span>
                              <span>
                                {r.guests} {r.guests === 1 ? "pessoa" : "pessoas"}
                              </span>
                              {r.phone && (
                                <>
                                  <span>&bull;</span>
                                  <span className="font-mono">{formatPhoneDisplay(r.phone, r.phoneClean)}</span>
                                </>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              onClick={() => handleToggleStatus(r)}
                              disabled={isSaving}
                              className={`px-2 py-0.5 rounded text-[10px] font-semibold cursor-pointer border ${
                                r.status === "ativa"
                                  ? "bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100"
                                  : "bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100"
                              }`}
                              title="Clique para alternar entre Ativa e Cancelada"
                            >
                              {r.status === "ativa" ? "Ativa" : "Cancelada"}
                            </button>
                            <button
                              onClick={() => handleDeleteContact(r)}
                              disabled={isSaving}
                              className="p-1 text-zinc-400 hover:text-rose-600 cursor-pointer"
                              title="Remover"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* Email Body Preview */}
                <div className="rounded-lg border border-zinc-200 bg-white overflow-hidden flex flex-col">
                  <div className="px-3.5 py-2 bg-emerald-50/70 border-b border-emerald-200/70 flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-emerald-950">
                      Corpo do E-mail (somente ativas)
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={handleDownloadTxt}
                        className="inline-flex items-center gap-1 rounded border border-zinc-300 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                      >
                        <Download className="h-3 w-3" />
                        .txt
                      </button>
                      <button
                        onClick={handleCopyEmail}
                        className="inline-flex items-center gap-1 rounded bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 cursor-pointer"
                      >
                        {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        {copied ? "Copiado!" : "Copiar E-mail"}
                      </button>
                    </div>
                  </div>
                  <textarea
                    readOnly
                    value={emailText}
                    className="flex-1 min-h-[260px] w-full p-3.5 text-xs font-mono text-zinc-800 bg-white resize-none focus:outline-hidden leading-relaxed"
                  />
                </div>
              </div>
            </>
          ) : (
            /* Tab 2: WhatsApp Contacts CRM */
            <div className="space-y-4">
              {/* Stats */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-lg border border-zinc-200 bg-zinc-50/60 p-3">
                  <p className="text-[10px] font-semibold uppercase text-zinc-500">Total Salvo</p>
                  <p className="text-xl font-bold text-zinc-950 tabular-nums">{stats.total}</p>
                </div>
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-3">
                  <p className="text-[10px] font-semibold uppercase text-emerald-700">Ativos</p>
                  <p className="text-xl font-bold text-emerald-800 tabular-nums">{stats.active}</p>
                </div>
                <div className="rounded-lg border border-rose-200 bg-rose-50/50 p-3">
                  <p className="text-[10px] font-semibold uppercase text-rose-700">Cancelados</p>
                  <p className="text-xl font-bold text-rose-800 tabular-nums">{stats.cancelled}</p>
                </div>
                <div className="rounded-lg border border-sky-200 bg-sky-50/50 p-3">
                  <p className="text-[10px] font-semibold uppercase text-sky-700">Com Telefone</p>
                  <p className="text-xl font-bold text-sky-800 tabular-nums">{stats.withPhone}</p>
                </div>
              </div>

              {/* Filters & Export */}
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="h-3.5 w-3.5 text-zinc-400 absolute left-2.5 top-2" />
                    <input
                      type="text"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      placeholder="Buscar nome ou telefone..."
                      className="rounded-md border border-zinc-300 bg-white pl-8 pr-3 py-1.5 text-xs w-52"
                    />
                  </div>
                  <select
                    value={filterStatus}
                    onChange={(e) => setFilterStatus(e.target.value as any)}
                    className="rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="all">Todos os status</option>
                    <option value="ativa">Apenas Ativos</option>
                    <option value="cancelada">Apenas Cancelados</option>
                  </select>
                  <select
                    value={filterApt}
                    onChange={(e) => setFilterApt(e.target.value as any)}
                    className="rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="all">Todos os aptos</option>
                    <option value="flatincrivel-229">Apto 229</option>
                    <option value="flatincrivel-320">Apto 320</option>
                  </select>
                  <label className="inline-flex items-center gap-1.5 text-xs text-zinc-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={onlyWithPhone}
                      onChange={(e) => setOnlyWithPhone(e.target.checked)}
                    />
                    Só com telefone
                  </label>
                </div>

                <button
                  onClick={handleExportContactsCsv}
                  disabled={filteredContacts.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  Exportar CSV ({filteredContacts.length})
                </button>
              </div>

              {/* Contacts Table */}
              <div className="rounded-lg border border-zinc-200 overflow-x-auto bg-white">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-zinc-50 border-b border-zinc-200 text-zinc-600">
                    <tr>
                      <th className="py-2 px-3 font-semibold">Nome</th>
                      <th className="py-2 px-3 font-semibold">Telefone / WhatsApp</th>
                      <th className="py-2 px-3 font-semibold">Apto</th>
                      <th className="py-2 px-3 font-semibold">Origem</th>
                      <th className="py-2 px-3 font-semibold">Check-in / Out</th>
                      <th className="py-2 px-3 font-semibold">Status</th>
                      <th className="py-2 px-3 font-semibold text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {filteredContacts.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-zinc-400">
                          Nenhum contato encontrado com os filtros atuais.
                        </td>
                      </tr>
                    ) : (
                      filteredContacts.map((c) => {
                        const normalizedClean = cleanPhoneDigits(c.phone || c.phoneClean);
                        const waUrl = formatWhatsAppUrl(normalizedClean, c.name);
                        return (
                          <tr key={c.id} className="hover:bg-zinc-50/60">
                            <td className="py-2 px-3 font-medium text-zinc-900 whitespace-nowrap">
                              {c.name}
                            </td>
                            <td className="py-2 px-3 font-mono whitespace-nowrap">
                              {waUrl ? (
                                <a
                                  href={waUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-emerald-700 hover:underline font-semibold"
                                >
                                  <Phone className="h-3 w-3" />
                                  {formatPhoneDisplay(c.phone, normalizedClean)}
                                </a>
                              ) : (
                                <span className="text-zinc-400">—</span>
                              )}
                            </td>
                            <td className="py-2 px-3 whitespace-nowrap">{c.aptLabel}</td>
                            <td className="py-2 px-3 uppercase text-[10px] text-zinc-500">
                              {c.source}
                            </td>
                            <td className="py-2 px-3 text-zinc-600 whitespace-nowrap">
                              {formatDateBr(c.checkin)} – {formatDateBr(c.checkout)}
                            </td>
                            <td className="py-2 px-3 whitespace-nowrap">
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                  c.status === "ativa"
                                    ? "bg-emerald-100 text-emerald-800"
                                    : "bg-rose-100 text-rose-800"
                                }`}
                              >
                                {c.status === "ativa" ? "Ativa" : "Cancelada"}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-right">
                              <button
                                onClick={() => handleDeleteContact(c)}
                                className="p-1 text-zinc-400 hover:text-rose-600 cursor-pointer"
                                title="Excluir contato"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="border-t border-zinc-200 px-5 py-3 bg-zinc-50/60 flex justify-end">
          <button
            onClick={onClose}
            className="rounded-lg border border-zinc-300 bg-white px-4 py-1.5 text-xs font-semibold text-zinc-700 hover:bg-zinc-100 cursor-pointer"
          >
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}
