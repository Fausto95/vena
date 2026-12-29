import Text from './Text'
export function Badge(label: string) {
  return <Text accessible={true}>{label}</Text>
}
