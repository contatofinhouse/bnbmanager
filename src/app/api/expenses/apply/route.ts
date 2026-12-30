import { NextRequest, NextResponse } from "next/server";
import { getPropertyData, savePropertyData, withPropertyLock, normalizePropertyId } from "@/lib/data-store";
import { PropertyData } from "@/lib/types";

export const dynamic = "force-dynamic";

interface ExpenseApplyInput {
  propertyId: string;
  monthKey: string;
  categoria: string;
  valor: number;
  fornecedor?: string;
  data?: string | null;
  diarias?: number;
  tipo?: "receita" | "despesa";
  mode?: "add" | "replace";
}

const CATEGORY_LABELS: Record<string, string> = {
  condominio: "Condomínio",
  energia_eletrica: "Energia Elétrica",
  iptu: "IPTU",
  financiamento: "Financiamento Imobiliário",
  manutencao: "Manutenção / Reposição",
  capex: "CAPEX / Investimentos",
  lavanderia_diarista: "Lavanderia / Diarista",
  administracao: "Administração",
  receita_offsite: "Receita Off Booking (Locação Direta)",
  diarias_pet: "Diárias Pet",
  outros: "Outras Despesas",
  total_despesas_fixas: "Total Despesas Fixas",
  fc_operacional: "FC Operacional",
  cotas_distribuicao: "Distribuição por Cota",
};

function columnSortWeight(key: string): number {
  if (key.endsWith("-total")) {
    const y = parseInt(key.split("-")[0], 10) || 0;
    return y * 100 + 12.5;
  }
  const [yStr, mStr] = key.split("-");
  const y = parseInt(yStr, 10) || 0;
  const m = parseInt(mStr, 10) || 0;
  return y * 100 + m;
}

function applySingleItemToData(cloned: PropertyData, propertyId: string, item: ExpenseApplyInput) {
  const monthKey = (item.monthKey || "").trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) {
    throw new Error(`Mês de competência inválido ("${monthKey}"). Use o formato YYYY-MM (ex: 2026-10).`);
  }

  const rawValor = typeof item.valor === "number" ? item.valor : parseFloat(String(item.valor));
  if (isNaN(rawValor)) {
    throw new Error("Valor numérico inválido.");
  }

  const isReplace = item.mode === "replace";
  if (!isReplace && Math.abs(rawValor) === 0) {
    throw new Error("O valor do lançamento está zerado (R$ 0,00). Informe um valor maior que zero.");
  }

  // Ensure month column exists and columns remain chronologically ordered
  const colExists = cloned.columns.some((c: any) => c.key === monthKey);
  if (!colExists) {
    const [y, m] = monthKey.split("-");
    const monthNames = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
    const monthLabels = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
    const mIdx = parseInt(m, 10) - 1;
    const nextCol = cloned.columns.length > 0 ? Math.max(...cloned.columns.map((c: any) => c.col || 0)) + 1 : 1;
    cloned.columns.push({
      key: monthKey,
      year: parseInt(y, 10),
      month: monthNames[mIdx],
      label: `${monthLabels[mIdx]}/${y.slice(-2)}`,
      col: nextCol,
      isTotal: false,
    });
    cloned.columns.sort((a, b) => columnSortWeight(a.key) - columnSortWeight(b.key));
  }

  const categoria = item.categoria;
  const isReceita = categoria === "receita_offsite" || categoria === "diarias_pet" || item.tipo === "receita";
  const deltaVal = isReceita ? Math.abs(rawValor) : -Math.abs(rawValor);
  const additionalDiarias = typeof item.diarias === "number" ? Math.max(0, item.diarias) : 0;
  const itemData = item.data || null;

  const getVal = (id: string): number => {
    const r = cloned.rows.find((x: any) => x.id === id);
    const v = r?.values[monthKey];
    return typeof v === "number" ? v : 0;
  };

  const setVal = (
    id: string,
    val: number | string | null,
    type: "currency" | "int" | "percent" = "currency",
    isHighlight = false
  ) => {
    let r = cloned.rows.find((x: any) => x.id === id);
    if (!r) {
      r = { id, label: CATEGORY_LABELS[id] || id, type, isHighlight, values: {} };
      // Insert new expense rows right before fc_operacional or at end so table order stays logical
      const fcIdx = cloned.rows.findIndex((x: any) => x.id === "fc_operacional");
      if (fcIdx >= 0 && id !== "fc_operacional" && id !== "cotas_distribuicao") {
        cloned.rows.splice(fcIdx, 0, r);
      } else {
        cloned.rows.push(r);
      }
    }
    r.values[monthKey] = val;
  };

  // Ensure dias_no_mes is populated if this is a brand new month column
  if (!getVal("dias_no_mes")) {
    const [yStr, mStr] = monthKey.split("-");
    const daysInMonth = new Date(parseInt(yStr, 10), parseInt(mStr, 10), 0).getDate();
    if (cloned.rows.some((r) => r.id === "dias_no_mes")) {
      setVal("dias_no_mes", daysInMonth, "int");
    }
  }

  // 1. Update target category
  const currCatVal = getVal(categoria);
  const finalVal = isReplace ? deltaVal : Math.round((currCatVal + deltaVal) * 100) / 100;
  setVal(categoria, finalVal);

  // 2. If it's offsite revenue, handle additional diarias and offsite record array
  if (categoria === "receita_offsite") {
    if (!cloned.offsite) cloned.offsite = [];
    cloned.offsite.push({
      checkin: itemData,
      checkout: null,
      receita_bruta: Math.abs(rawValor),
      lavanderia: 0,
    });

    if (additionalDiarias > 0) {
      const currDiarias = getVal("diarias");
      const newDiarias = isReplace ? additionalDiarias : currDiarias + additionalDiarias;
      setVal("diarias", newDiarias, "int");

      const diasNoMes = getVal("dias_no_mes") || 30;
      if (diasNoMes > 0) {
        const newOcupacao = Math.round((newDiarias / diasNoMes) * 10000) / 10000;
        setVal("ocupacao", newOcupacao, "percent");
      }
    }
  }

  // 3. Recalculate operational revenue & net metrics
  const rAirbnb = getVal("receita_airbnb");
  const rBooking = getVal("receita_booking");
  const rOffsite = getVal("receita_offsite");
  const rPet = getVal("diarias_pet");
  const devolucao = getVal("devolucao_cliente");
  const ajusteErro = getVal("ajuste_erro_report");
  const cBooking = getVal("comissao_booking");
  const lavanderia = getVal("lavanderia_diarista");
  const adm = getVal("administracao");
  const recepcao = getVal("recepcao");
  const manut = getVal("manutencao");

  const operationalIds = [
    "receita_airbnb",
    "receita_booking",
    "receita_offsite",
    "diarias_pet",
    "comissao_booking",
    "lavanderia_diarista",
    "administracao",
    "devolucao_cliente",
    "recepcao",
  ];

  const hasFcOperacionalRow = cloned.rows.some((r) => r.id === "fc_operacional");
  // On Copan (no fc_operacional row by default), manutencao sits above receita_liquida_locacao
  const manutInLiquidaLocacao = propertyId === "copan" && !hasFcOperacionalRow;

  if (operationalIds.includes(categoria) || isReceita || (manutInLiquidaLocacao && categoria === "manutencao")) {
    const faturamentoBruto = Math.round((rAirbnb + rBooking + rOffsite + rPet + devolucao + ajusteErro) * 100) / 100;
    const rLiquida = Math.round(
      (faturamentoBruto + cBooking + lavanderia + adm + recepcao + (manutInLiquidaLocacao ? manut : 0)) * 100
    ) / 100;
    setVal("receita_liquida_locacao", rLiquida, "currency", true);

    const totalDiarias = getVal("diarias");
    if (totalDiarias > 0) {
      setVal("media_diaria_hospede", Math.round((faturamentoBruto / totalDiarias) * 100) / 100);
      const medLiq =
        propertyId === "copan"
          ? Math.round(((faturamentoBruto + lavanderia) / totalDiarias) * 100) / 100
          : Math.round((rLiquida / totalDiarias) * 100) / 100;
      setVal("media_diaria_liquido", medLiq);
    }
  }

  // 4. Recalculate Fixed Expenses & FC Operacional
  const liqLocacao = getVal("receita_liquida_locacao");
  const cond = getVal("condominio");
  const luz = getVal("energia_eletrica");
  const iptu = getVal("iptu");
  const fin = getVal("financiamento");
  const capex = getVal("capex");
  const outros = getVal("outros");

  const hasAnyFixedOrPostExpense =
    hasFcOperacionalRow ||
    cond !== 0 ||
    luz !== 0 ||
    iptu !== 0 ||
    fin !== 0 ||
    outros !== 0 ||
    (!manutInLiquidaLocacao && (manut !== 0 || capex !== 0));

  if (hasAnyFixedOrPostExpense) {
    const totalFixas = Math.round((cond + luz + iptu + fin) * 100) / 100;
    if (cloned.rows.some((r) => r.id === "total_despesas_fixas") || totalFixas !== 0) {
      setVal("total_despesas_fixas", totalFixas);
    }

    const manutPost = manutInLiquidaLocacao ? 0 : manut;
    const fcOperacional = Math.round((liqLocacao + cond + luz + iptu + fin + manutPost + capex + outros) * 100) / 100;
    setVal("fc_operacional", fcOperacional, "currency", true);

    // Keep saldo_conta synchronized forward across regular columns
    const saldoRow = cloned.rows.find((r: any) => r.id === "saldo_conta");
    const fcRow = cloned.rows.find((r: any) => r.id === "fc_operacional");
    if (saldoRow && fcRow) {
      const regCols = cloned.columns.filter((c: any) => !c.isTotal);
      const startIdx = regCols.findIndex((c: any) => c.key === monthKey);
      if (startIdx > 0) {
        for (let i = startIdx; i < regCols.length; i++) {
          const curKey = regCols[i].key;
          const prevKey = regCols[i - 1].key;
          // Only update subsequent months if they already had a saldo_conta or if it's the target month
          if (i > startIdx && (saldoRow.values[curKey] === undefined || saldoRow.values[curKey] === null)) {
            break;
          }
          const prevSaldo = typeof saldoRow.values[prevKey] === "number" ? (saldoRow.values[prevKey] as number) : 0;
          const curFc = typeof fcRow.values[curKey] === "number" ? (fcRow.values[curKey] as number) : 0;
          saldoRow.values[curKey] = Math.round((prevSaldo + curFc) * 100) / 100;
        }
      }
    }

    // If Flat 229 (3 cotas), update cotas_distribuicao
    if (cloned.property.cotas === 3) {
      setVal("cotas_distribuicao", Math.round((fcOperacional / 3) * 100) / 100, "currency", true);
    }
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    // Support both batch `{ items: [...] }` and single item `{ propertyId, monthKey, categoria, valor, ... }`
    const rawItems: ExpenseApplyInput[] = Array.isArray(body.items) ? body.items : [body];

    if (rawItems.length === 0) {
      return NextResponse.json({ error: "Nenhum lançamento enviado." }, { status: 400 });
    }

    for (const it of rawItems) {
      if (!it.propertyId || !it.monthKey || !it.categoria || typeof it.valor !== "number") {
        return NextResponse.json(
          { error: "Dados incompletos no lançamento (imóvel, mês, categoria ou valor ausente)." },
          { status: 400 }
        );
      }
    }

    // Group items by normalized propertyId so all items for the same property are applied atomically in a single save
    const byProperty = new Map<string, ExpenseApplyInput[]>();
    for (const it of rawItems) {
      const normProp = normalizePropertyId(it.propertyId);
      const list = byProperty.get(normProp) || [];
      list.push({ ...it, propertyId: normProp });
      byProperty.set(normProp, list);
    }

    const updatedByProperty: Record<string, PropertyData> = {};
    let lastSaveResult: { success: boolean; storageType: string } = { success: true, storageType: "local-memory" };
    let primaryPropertyId = normalizePropertyId(rawItems[0].propertyId);

    for (const [propId, propItems] of Array.from(byProperty.entries())) {
      await withPropertyLock(propId, async () => {
        const currentData = await getPropertyData(propId);
        const cloned: PropertyData = JSON.parse(JSON.stringify(currentData));

        for (const item of propItems) {
          applySingleItemToData(cloned, propId, item);
        }

        lastSaveResult = await savePropertyData(propId, cloned);
        updatedByProperty[propId] = cloned;
      });
    }

    return NextResponse.json({
      success: true,
      appliedCount: rawItems.length,
      saveResult: lastSaveResult,
      updatedData: updatedByProperty[primaryPropertyId],
      updatedByProperty,
    });
  } catch (error: any) {
    console.error("Apply expense error:", error);
    return NextResponse.json({ error: error.message || "Erro interno ao gravar lançamento." }, { status: 400 });
  }
}
