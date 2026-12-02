const path = require('path')
const webpack = require('webpack')
const dotenv = require('dotenv')
const HtmlWebpackPlugin = require('html-webpack-plugin')
const CopyWebpackPlugin = require('copy-webpack-plugin')

const env = dotenv.config().parsed || {}

module.exports = {
  mode: 'development',

  entry: {
    popup: './src/popup/index.tsx',
    options: './src/options/index.tsx',
    background: './src/background.ts',
    content: './src/content.ts',
    'reading-content': './src/reading-content.ts',
    'window-bridge': './src/window-bridge.ts',
  },

  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: '[name].js',
    clean: true,
  },

  resolve: {
    extensions: ['.tsx', '.ts', '.js'],
  },

  module: {
    rules: [
      {
        test: /\.tsx?$/,
        exclude: /node_modules/,
        use: 'ts-loader',
      },

      {
        test: /\.css$/,
        use: ['style-loader', 'css-loader'],
      },
    ],
  },

  plugins: [
    new webpack.DefinePlugin({
      'process.env': JSON.stringify({
        ...process.env,
        ...env,
      }),
    }),

    new HtmlWebpackPlugin({
      template: './src/popup/index.html',
      filename: 'popup.html',
      chunks: ['popup'],
    }),

    new HtmlWebpackPlugin({
      template: './src/options/index.html',
      filename: 'options.html',
      chunks: ['options'],
    }),
    new HtmlWebpackPlugin({
    template: './src/window-bridge.html',
    filename: 'window-bridge.html',
    chunks: ['window-bridge'],
    }),

    new CopyWebpackPlugin({
      patterns: [
        {
          from: './public/manifest.json',
          to: 'manifest.json',
        },
        {
          from: './public/reading-highlight.css',
          to: 'reading-highlight.css',
        },
        {
          from: './public/icons',
          to: 'icons',
          noErrorOnMissing: true,
        },
      ],
    }),
  ],

  devtool: 'source-map',
}
