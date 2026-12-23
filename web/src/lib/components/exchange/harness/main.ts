import '@fontsource-variable/inter';
import '@fontsource-variable/source-serif-4';
import '../../../styles/tokens.css';
import '../../../styles/base.css';
import { mount } from 'svelte';
import Harness from './Harness.svelte';

mount(Harness, { target: document.getElementById('app')! });
