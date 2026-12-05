import { ContaAnalitica } from '../types';

export const CONTAS_PADRAO_SUPERLOGICA: ContaAnalitica[] = [
  { id: '2.1.1', codigo: '2.1.1', nome: 'Água e Esgoto', tipo: 'analitica', categoria: 'agua' },
  { id: '2.1.2', codigo: '2.1.2', nome: 'Energia Elétrica', tipo: 'analitica', categoria: 'energia' },
  { id: '2.1.3', codigo: '2.1.3', nome: 'Telefone e Internet', tipo: 'analitica', categoria: 'telefone' },
  { id: '2.1.4', codigo: '2.1.4', nome: 'Manutenção e Conservação', tipo: 'analitica', categoria: 'manutencao' },
  { id: '2.1.5', codigo: '2.1.5', nome: 'Limpeza e Conservação', tipo: 'analitica', categoria: 'manutencao' },
  { id: '2.1.6', codigo: '2.1.6', nome: 'Honorários de Administração', tipo: 'analitica', categoria: 'admin' },
  { id: '2.1.7', codigo: '2.1.7', nome: 'Seguros', tipo: 'analitica', categoria: 'admin' },
  { id: '2.1.8', codigo: '2.1.8', nome: 'Despesas Jurídicas', tipo: 'analitica', categoria: 'admin' },
  { id: '2.1.9', codigo: '2.1.9', nome: 'Material de Escritório e Consumo', tipo: 'analitica', categoria: 'admin' },
  { id: '2.2.1', codigo: '2.2.1', nome: 'Salários e Ordenados', tipo: 'analitica', categoria: 'salario' },
  { id: '2.2.2', codigo: '2.2.2', nome: 'Encargos Sociais (INSS, FGTS)', tipo: 'analitica', categoria: 'salario' },
  { id: '2.2.3', codigo: '2.2.3', nome: 'Benefícios (Vale Transporte / Alimentação)', tipo: 'analitica', categoria: 'salario' },
  { id: '2.3.1', codigo: '2.3.1', nome: 'Manutenção de Elevadores', tipo: 'analitica', categoria: 'manutencao' },
  { id: '2.3.2', codigo: '2.3.2', nome: 'Manutenção de Portões e Automação', tipo: 'analitica', categoria: 'manutencao' },
  { id: '2.3.3', codigo: '2.3.3', nome: 'Recarga de Extintores e Vistorias', tipo: 'analitica', categoria: 'manutencao' },
  { id: '2.3.4', codigo: '2.3.4', nome: 'Jardinagem e Paisagismo', tipo: 'analitica', categoria: 'manutencao' },
  { id: '2.4.1', codigo: '2.4.1', nome: 'Tarifas Bancárias e Juros', tipo: 'analitica', categoria: 'admin' },
  { id: '2.5.1', codigo: '2.5.1', nome: 'Despesas Diversas / Eventuais', tipo: 'analitica', categoria: 'outros' },
];

export function detectCategoria(nome: string, codigo: string): ContaAnalitica['categoria'] {
  const text = `${nome} ${codigo}`.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  if (/agua|esgoto|saneamento|sabesp|sanasa|copasa|cedae|corsan|embasa|caesb|compesa/.test(text)) {
    return 'agua';
  }
  if (/energia|eletric|luz|cpfl|enel|light|cemig|celesc|coelba|copel|rge|neoenergia|forca/.test(text)) {
    return 'energia';
  }
  if (/telefone|telefonia|celular|internet|fibra|banda larga|vivo|claro|tim|oi|embratel/.test(text)) {
    return 'telefone';
  }
  if (/salario|ordenado|pessoal|folha|inss|fgts|ferias|13|rescisao|vale transport|vale refeic|vale aliment|uniforme|epi/.test(text)) {
    return 'salario';
  }
  if (/manutenc|elevador|portao|bomba|interfone|cftv|seguranca|portaria|limpeza|conservac|jardim|jardinagem|dedetiz|extintor|reparo|pintura/.test(text)) {
    return 'manutencao';
  }
  if (/administrac|tarifa|bancari|juridic|advoc|honorari|seguro|correio|malote|escritorio|impress|assembleia|auditoria/.test(text)) {
    return 'admin';
  }

  return 'outros';
}
