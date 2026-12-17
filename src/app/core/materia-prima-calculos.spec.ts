import { calcularMateriaPrimaMensual, calcularMateriaPrimaEnFecha } from './materia-prima-calculos';

describe('Materia prima con un precio por mes', () => {
  const sku = {
    items: [
      { materiaPrimaId: 1, ingrediente: 'Coco', kg: 2, litros: 2, costo: 999, costoOriginal: 999 },
      { materiaPrimaId: 2, ingrediente: 'Agua', kg: 1, litros: 1, costo: 999, costoOriginal: null },
    ],
  };
  const materiales = [
    { id: 1, nombre: 'Coco', costo_kg: 0.2 },
    { id: 2, nombre: 'Agua', costo_kg: 0.1 },
  ];

  const precios = [
    { materia_prima_id: 1, mes: '2026-03-01', costo_kg: 0.23 },
    { materia_prima_id: 1, mes: '2026-02-01', costo_kg: 0.25 },
  ];

  it('usa el precio del mes y no el costo fijo u original del catálogo', () => {
    const febrero = calcularMateriaPrimaMensual(sku, '2026-02', materiales, precios)!;
    const marzo = calcularMateriaPrimaMensual(sku, '2026-03', materiales, precios)!;
    expect(febrero.costo).toBeCloseTo(0.6);
    expect(febrero.porMateria.get(1)).toBeCloseTo(0.5);
    expect(marzo.costo).toBeCloseTo(0.56);
  });

  it('usa base antes del primer registro y conserva precios anteriores sin tomar futuros', () => {
    expect(calcularMateriaPrimaMensual(sku, '2026-01', materiales, precios)?.costo).toBeCloseTo(
      0.5,
    );
    expect(calcularMateriaPrimaMensual(sku, '2026-04', materiales, precios)?.costo).toBeCloseTo(
      0.56,
    );
  });

  it('conserva precios cero y resuelve el último día de febrero bisiesto', () => {
    const historico = [
      { materia_prima_id: 1, mes: '2024-02-01', costo_kg: 0 },
      { materia_prima_id: 1, mes: '2024-03-01', costo_kg: 10 },
    ];
    expect(calcularMateriaPrimaMensual(sku, '2024-02', materiales, historico)?.costo).toBeCloseTo(
      0.1,
    );
  });

  it('deja pendiente una presentación sin cantidades y rechaza duplicados', () => {
    expect(calcularMateriaPrimaMensual({ items: [] }, '2026-02', materiales, precios)).toBeNull();
    expect(() =>
      calcularMateriaPrimaMensual(sku, '2026-02', materiales, [...precios, precios[0]]),
    ).toThrow(/duplicado/);
  });

  it('rechaza precios que no correspondan al primer día del mes', () => {
    expect(() =>
      calcularMateriaPrimaMensual(sku, '2026-02', materiales, [
        { materia_prima_id: 1, mes: '2026-02-08', costo_kg: 0.25 },
      ]),
    ).toThrow(/mes inválidos/);
  });

  it('multiplica kg de producción por el precio de cada mes sin convertir litros a kg', () => {
    const presentacion = {
      items: [
        {
          materiaPrimaId: 1,
          ingrediente: 'Coco',
          kg: 1.61312,
          litros: 0.355,
          costo: 999,
          costoOriginal: null,
        },
      ],
    };
    const precios = [
      { materia_prima_id: 1, mes: '2026-06-01', costo_kg: 0.35 },
      { materia_prima_id: 1, mes: '2026-05-01', costo_kg: 0.29 },
    ];
    const [mayo, junio, julio] = ['2026-05', '2026-06', '2026-07'].map(
      (mes) => calcularMateriaPrimaMensual(presentacion, mes, materiales, precios)!,
    );
    expect(mayo.costo).toBeCloseTo(1.61312 * 0.29);
    expect(junio.costo).toBeCloseTo(1.61312 * 0.35);
    expect(junio.detalle[0]).toMatchObject({ kg: 1.61312, precioKg: 0.35, mesPrecio: '2026-06' });
    expect(julio.costo).toBeCloseTo(1.61312 * 0.35);
    expect(julio.detalle[0].mesPrecio).toBe('2026-06');
  });

  it('no aplica un precio futuro y mantiene precios cero o la base de otros ingredientes', () => {
    expect(calcularMateriaPrimaEnFecha(sku, '2026-02-01', materiales, precios)?.costo).toBeCloseTo(
      2 * 0.25 + 0.1,
    );
    expect(calcularMateriaPrimaEnFecha(sku, '2026-01-31', materiales, precios)?.costo).toBeCloseTo(
      0.5,
    );
    expect(
      calcularMateriaPrimaMensual(sku, '2026-02', materiales, [
        { materia_prima_id: 1, mes: '2026-02-01', costo_kg: 0 },
      ])?.costo,
    ).toBeCloseTo(0.1);
  });
});
