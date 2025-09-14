import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // Uncomment if you deploy to GitHub Pages (replace REPO_NAME)
  // base: '/REPO_NAME/',
})
