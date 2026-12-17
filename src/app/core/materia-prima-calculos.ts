import {
  ContextoCosteo,
  REGLAS_EXTRACCION_COCO,
  ReglaExtraccionCoco,
  valorarIngrediente,
} from './costeo-coco';
import {
  calcularSerie,
  MaterialBase,
  PrecioMensual,
  fechaHistoricaValida,
} from '../shared/historico-costos/historico-calculos';

export function calcularMateriaPrimaMensual(
  presentacion: ContextoCosteo,
  mes: string,
  materiales: MaterialBase[],
  precios: PrecioMensual[],
  reglas: readonly ReglaExtraccionCoco[] = REGLAS_EXTRACCION_COCO,
) {
  return calcularMateriaPrimaEnFecha(
    presentacion,
    fechaCierreMes(mes),
    materiales,
    precios,
    reglas,
  );
}

export function fechaCierreMes(mes: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) throw new Error('Mes de materia prima inválido.');
  const [anio, numeroMes] = mes.split('-').map(Number);
  const ultimoDia = new Date(Date.UTC(anio, numeroMes, 0)).getUTCDate();
  return `${mes}-${ultimoDia}`;
}

/** Precio vigente y consumo compartidos con catálogo e histórico; los kg originales son referencia. */
export function calcularMateriaPrimaEnFecha(
  presentacion: ContextoCosteo,
  fecha: string,
  materiales: MaterialBase[],
  precios: PrecioMensual[],
  reglas: readonly ReglaExtraccionCoco[] = REGLAS_EXTRACCION_COCO,
) {
  if (!fechaHistoricaValida(fecha)) throw new Error('Fecha de materia prima inválida.');
  if (!presentacion.items.length) return null;
  const porMateria = new Map<number, number>();
  const detalle = presentacion.items.map((item) => {
    const vigente = precios
      .filter((p) => p.materia_prima_id === item.materiaPrimaId && p.mes <= fecha)
      .sort((a, b) => b.mes.localeCompare(a.mes))[0];
    const base = materiales.find((m) => m.id === item.materiaPrimaId);
    const precioKg = vigente?.costo_kg ?? base?.costo_kg ?? null;
    const valoracion =
      precioKg === null ? null : valorarIngrediente(presentacion, item, precioKg, reglas);
    return {
      materiaPrimaId: item.materiaPrimaId,
      nombre: item.ingrediente,
      kg: valoracion?.kgCosteo ?? item.kg,
      kgRegistrados: item.kg,
      diferenciaKg: valoracion?.diferenciaKg ?? 0,
      rendimientoAplicado: valoracion?.rendimientoAplicado ?? false,
      precioKg,
      mesPrecio: vigente?.mes.slice(0, 7) ?? null,
    };
  });
  for (const item of presentacion.items) {
    const [punto] = calcularSerie(
      [fecha],
      [{ materia_prima_id: item.materiaPrimaId, kg: item.kg }],
      materiales,
      precios,
      presentacion,
      reglas,
    );
    porMateria.set(item.materiaPrimaId, (porMateria.get(item.materiaPrimaId) ?? 0) + punto.costo);
  }
  return {
    costo: [...porMateria.values()].reduce((total, costo) => total + costo, 0),
    porMateria,
    detalle,
  };
}
