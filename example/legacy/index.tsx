import React, { useState } from 'react'
import { AppRegistry, Platform, Pressable, StyleSheet, Text, View } from 'react-native'

function App() {
  const [count, setCount] = useState(0)

  return (
    <View style={styles.page}>
      <Text style={styles.label}>VENA / {Platform.OS.toUpperCase()}</Text>
      <Text style={styles.title}>Ready to render</Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => setCount((value) => value + 1)}
        style={styles.button}
      >
        <Text style={styles.text}>Count {count}</Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  page: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#112737' },
  label: { color: '#81ebb3', fontSize: 14, fontWeight: '700', letterSpacing: 2 },
  title: { color: '#fff', fontSize: 32, fontWeight: '600', marginVertical: 20 },
  button: {
    backgroundColor: '#81ebb3',
    paddingHorizontal: 36,
    paddingVertical: 16,
    borderRadius: 28,
  },
  text: { color: '#112737', fontSize: 18, fontWeight: '600' },
})

AppRegistry.registerComponent('main', () => App)
