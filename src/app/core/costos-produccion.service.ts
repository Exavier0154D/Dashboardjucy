import { Injectable, inject } from '@angular/core';
import { SupabaseService } from './supabase.service';
import { requiereCarton, tiposEmpaqueRequeridos } from '../models/empaque.model';
import {
  calcularEmpaque,
  calcularEmpaquesPorMes,
  ManoObraMensual,
  ResumenEmpaque,
  mesesManoObra,
  resolverManoObra,
  mesActualEcuador,
} from './costos-calculos';
import { GastoIndirectoMensual, leerGastosIndirectos } from './gastos-indirectos-calculos';

export interface CostosEmpaque {
  costoEmpaque: number;
  costoCarton: number;
  cartonAplica: boolean;
  cartonEstimado: boolean;
  cartonSinDato: boolean;
  empaqueEstimado: boolean;
  empaqueSinDato: boolean;
}

/** Los campos de empaque heredados son la base: rigen antes del primer precio mensual. */
export interface CostosPresentacion extends CostosEmpaque {
  presentacionId: number;
  empaquePorProducto: boolean;
  empaquesPorMes?: (CostosEmpaque & { mes: string })[];
  manoObra: ManoObraMensual[];
  gastosIndirectos: GastoIndirectoMensual[];
  meses: string[];
}

/** Empaque vigente en un mes (AAAA-MM): el de ese mes, el último anterior o la base. */
export function resolverEmpaque(costos: CostosPresentacion, mes: string): CostosEmpaque {
  return costos.empaquesPorMes?.filter((e) => e.mes <= mes).at(-1) ?? costos;
}

function resumirEmpaque(resumen: ResumenEmpaque): CostosEmpaque {
  return {
    costoEmpaque: resumen.costo,
    costoCarton: resumen.carton,
    cartonAplica: resumen.cartonAplica,
    cartonEstimado: resumen.cartonEstimado,
    cartonSinDato: resumen.cartonSinDato,
    empaqueEstimado: resumen.estimado,
    empaqueSinDato: resumen.sinDato,
  };
}

@Injectable({ providedIn: 'root' })
export class CostosProduccionService {
  private readonly db = inject(SupabaseService).client;

  async cargar(presentacionId: number): Promise<CostosPresentacion> {
    if (!Number.isSafeInteger(presentacionId) || presentacionId <= 0) {
      throw new Error('ID de presentación inválido.');
    }
    const [empaques, mensuales, registros, indirectos, presentacion] = await Promise.all([
      this.leer('empaque', 'id,presentacion_id,tipo,costo,estado', presentacionId),
      this.leer('empaque_mensual', 'presentacion_id,tipo,mes,costo', presentacionId, [
        'mes',
        'tipo',
      ]),
      this.leer(
        'costo_mano_obra',
        'id,presentacion_id,mes,costo_unitario,estimado',
        presentacionId,
      ),
      this.leer(
        'gasto_indirecto',
        'id,presentacion_id,mes,concepto,costo_unitario,estimado,observacion',
        presentacionId,
      ),
      this.db
        .from('presentacion')
        .select('litros,producto:producto_id(categoria,variante)')
        .eq('id', presentacionId)
        .single(),
    ]);
    if (presentacion.error)
      throw new Error(`No se pudo consultar el producto del SKU: ${presentacion.error.message}`);
    const datosPresentacion = presentacion.data as unknown as {
      litros: number | string;
      producto: { categoria: string; variante: string } | null;
    };
    const producto = datosPresentacion?.producto;
    if (!producto) throw new Error('No se encontró el producto del SKU seleccionado.');
    const manoObra: ManoObraMensual[] = registros.map((r) => {
      if (
        Number(r['presentacion_id']) !== presentacionId ||
        r['costo_unitario'] == null ||
        String(r['costo_unitario']).trim() === '' ||
        typeof r['estimado'] !== 'boolean'
      ) {
        throw new Error('Registro de mano de obra inválido para el SKU seleccionado.');
      }
      return {
        mes: String(r['mes']),
        costo_unitario: Number(r['costo_unitario']),
        estimado: r['estimado'],
      };
    });
    const actual = mesActualEcuador();
    resolverManoObra(manoObra, `${actual}-01`);
    manoObra.sort((a, b) => a.mes.localeCompare(b.mes));
    const gastosIndirectos = leerGastosIndirectos(indirectos, presentacionId);
    const litros = Number(datosPresentacion.litros);
    const requeridos = tiposEmpaqueRequeridos(producto);
    const aplicables = (filas: Record<string, unknown>[]) =>
      filas.filter((e) => e['tipo'] !== 'Cartón' || requiereCarton(producto));
    const base = aplicables(empaques);
    const empaquesPorMes = calcularEmpaquesPorMes(
      base,
      aplicables(mensuales).map((e) => ({
        tipo: String(e['tipo']),
        mes: String(e['mes']),
        costo: Number(e['costo'] ?? NaN),
      })),
      presentacionId,
      litros,
      requeridos,
    ).map((e) => ({ mes: e.mes, ...resumirEmpaque(e) }));
    const meses = [
      ...new Set([
        ...mesesManoObra(manoObra, actual),
        ...gastosIndirectos.map((g) => g.mes.slice(0, 7)),
        ...empaquesPorMes.map((e) => e.mes),
      ]),
    ].sort();
    return {
      presentacionId,
      ...resumirEmpaque(calcularEmpaque(base, presentacionId, litros, requeridos)),
      empaquePorProducto: false,
      empaquesPorMes,
      manoObra,
      gastosIndirectos,
      meses,
    };
  }

  private async leer(
    tabla: string,
    columnas: string,
    presentacionId: number,
    orden: string[] = ['id'],
  ): Promise<Record<string, unknown>[]> {
    const filas: Record<string, unknown>[] = [];
    let inicio = 0;
    while (true) {
      let consulta = this.db
        .from(tabla)
        .select(columnas, { count: 'exact' })
        .eq('presentacion_id', presentacionId);
      for (const columna of orden) consulta = consulta.order(columna, { ascending: true });
      const { data, error, count } = await consulta.range(inicio, inicio + 499);
      if (error) throw new Error(`No se pudo leer ${tabla}: ${error.message}`);
      if (data === null || count === null) throw new Error(`Respuesta incompleta de ${tabla}.`);
      const pagina = data as unknown as Record<string, unknown>[];
      filas.push(...pagina);
      inicio += pagina.length;
      if (inicio >= count) return filas;
      if (!pagina.length)
        throw new Error(`La lectura de ${tabla} se interrumpió antes de completarse.`);
    }
  }
}
