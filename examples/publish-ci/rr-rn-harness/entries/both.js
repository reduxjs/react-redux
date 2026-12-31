import * as rr from 'react-redux'
import * as s from 'react-redux/signals'
import { createApi } from '@reduxjs/toolkit/query/react'
globalThis.x = [rr.useSelector, s.useSelector, createApi]
