import label from './platform'
export function title(name: string): string {
  return label + ' · ' + name
}
export const greeting = title('Vena')
